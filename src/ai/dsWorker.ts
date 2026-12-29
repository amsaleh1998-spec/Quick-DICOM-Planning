/// <reference lib="webworker" />
// Runs DentalSegmentator (Dot et al., J Dent 2024) or TotalSegmentator's teeth model (Wasserthal
// et al.; see teethPlan.ts) – both nnU-Net – off the main thread with ONNX Runtime Web: WebGPU when
// the browser offers it, otherwise WebAssembly (CPU).
import type * as OrtNs from 'onnxruntime-web';
import type { Vec3 } from '../math';
import { DS_NET, contextBox, modelAxes } from './dsPlan';
import { DsEngine, EngineInput, EngineNet, EngineResult, Head, boxStats, nonzeroBox } from './dsEngine';
import { GpuInfo, findGpu, gpuBuffersTooSmall } from './gpu';
import { TEETH_CLASSES, TEETH_FIND, TEETH_LUT, TEETH_NET, dropCrumbs, joinSplit, sortCrowns, teethBox } from './teethPlan';
import { AiModel, modelCacheName, modelFile, modelFiles, modelManifest } from './modelCache';

type Ort = typeof OrtNs;

export interface StartMsg {
  type: 'start';
  model: AiModel;
  modelBase: string;
  ortBase: string;
  input: EngineInput;
  prefer: 'auto' | 'wasm';
}

export type WorkerMsg =
  | { type: 'progress'; phase: 'download'; done: number; total: number }
  | { type: 'progress'; phase: 'init'; device: string; gpu?: string }
  /** the teeth model: looking for the teeth in the whole region first */
  | { type: 'progress'; phase: 'find'; done: number; total: number; device: string; gpu?: string }
  | { type: 'progress'; phase: 'run'; done: number; total: number; skipped: number; device: string; gpu?: string; msPerTile: number }
  | { type: 'progress'; phase: 'finish' }
  | { type: 'note'; text: string }
  | { type: 'done'; cls: Uint8Array; margin: Uint8Array; counts: number[]; device: string; seconds: number; tiles: number; skipped: number }
  | { type: 'error'; message: string };

const post = (m: WorkerMsg, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

/** fp16 weights -> fp32 */
function widen(parts: ArrayBuffer[]): Uint8Array {
  const T = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h & 0x8000 ? -1 : 1;
    const e = (h >> 10) & 31;
    const m = h & 1023;
    T[h] = e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
  }
  const n = parts.reduce((a, p) => a + p.byteLength, 0) / 2;
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) {
    const h = new Uint16Array(p);
    for (let i = 0; i < h.length; i++) out[o + i] = T[h[i]];
    o += h.length;
  }
  return new Uint8Array(out.buffer);
}

/** head.bin: weights [classes][channels], biases, the features of an empty tile */
function readHead(buf: ArrayBuffer, channels: number): Head {
  const f = new Float32Array(buf);
  const n = TEETH_CLASSES * channels;
  return { classes: TEETH_CLASSES, weights: f.slice(0, n), bias: f.slice(n, n + TEETH_CLASSES), air: f.slice(n + TEETH_CLASSES) };
}

self.onmessage = async (e: MessageEvent<StartMsg>) => {
  if (e.data.type !== 'start') return;
  const { model, modelBase, ortBase, input, prefer } = e.data;
  const plan = model === 'dentalsegmentator' ? DS_NET : TEETH_NET;
  try {
    const t0 = performance.now();
    // ---- model --------------------------------------------------------------------
    // the manifest is checked online (new model version?), the last copy is used offline
    const man = await modelManifest(modelBase);
    const cacheName = modelCacheName(man);
    const files = modelFiles(man);
    const total = files.reduce((a, f) => a + f.bytes, 0);
    let done = 0;
    const onBytes = (n: number) => {
      done += n;
      post({ type: 'progress', phase: 'download', done, total });
    };
    const graph3d = new Uint8Array(await modelFile(modelBase, cacheName, man.graph, onBytes));
    const graph2d = man.graph2d ? new Uint8Array(await modelFile(modelBase, cacheName, man.graph2d, onBytes)) : null;
    const head = man.head ? readHead(await modelFile(modelBase, cacheName, man.head, onBytes), plan.channels) : undefined;
    const chunks: ArrayBuffer[] = [];
    for (const c of man.weights.chunks) chunks.push(await modelFile(modelBase, cacheName, c, onBytes));
    const weights = widen(chunks);
    chunks.length = 0;

    // ---- runtime ------------------------------------------------------------------
    // load the whole runtime once up front: the service worker keeps a copy, so later runs work offline
    // (the runtime itself fetches some of these files only when it needs them)
    await Promise.all(
      ['ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'].map((f) =>
        fetch(ortBase + f)
          .then((r) => r.arrayBuffer())
          .catch(() => undefined),
      ),
    );
    const ort: Ort = await import(/* @vite-ignore */ ortBase + 'ort.webgpu.min.mjs');
    ort.env.wasm.wasmPaths = ortBase;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4)) : 1;
    ort.env.logLevel = 'error';
    const external = [{ path: man.weights.externalPath, data: weights }];
    let gpu: GpuInfo | null = null;
    const create = async (device: 'webgpu' | 'wasm') => {
      post({ type: 'progress', phase: 'init', device, gpu: device === 'webgpu' ? gpu?.label : undefined });
      return ort.InferenceSession.create(device === 'webgpu' && graph2d ? graph2d : graph3d, {
        executionProviders: [device],
        externalData: external,
        graphOptimizationLevel: 'all',
      });
    };
    let device: 'webgpu' | 'wasm' = 'wasm';
    let session: OrtNs.InferenceSession | null = null;
    if (prefer === 'auto') {
      const found = await findGpu();
      const why = typeof found === 'string' ? found : gpuBuffersTooSmall(found, plan.patch) ? `the graphics card (${found.label}) has too little memory for the model` : null;
      if (why) post({ type: 'note', text: `Running on the CPU (${why}) – this takes much longer than on a graphics card.` });
      else {
        gpu = found as GpuInfo;
        // the adapter we checked (high-performance), not whatever the runtime would pick
        ort.env.webgpu.adapter = gpu.adapter as OrtNs.Env.WebGpuFlags['adapter'];
        ort.env.webgpu.powerPreference = 'high-performance';
        try {
          session = await create('webgpu');
          device = 'webgpu';
        } catch (err) {
          post({ type: 'note', text: `The graphics card could not run the model (${(err as Error).message.slice(0, 160)}) – using the CPU instead.` });
        }
      }
    }
    if (!session) session = await create('wasm');
    if (device === 'wasm' && !self.crossOriginIsolated)
      post({ type: 'note', text: 'Using one CPU core only – reload the app once to let it use all cores.' });

    // ---- sliding window -----------------------------------------------------------
    const [P0, P1, P2] = plan.patch;
    const bufs = [new Float32Array(P0 * P1 * P2), new Float32Array(P0 * P1 * P2)];
    const run = async (x: Float32Array): Promise<Float32Array> => {
      const feeds = { input: new ort.Tensor('float32', x, [1, 1, P0, P1, P2]) };
      try {
        const r = await session!.run(feeds);
        return r.logits.data as Float32Array;
      } catch (err) {
        if (device !== 'webgpu') throw err;
        // e.g. lost GPU / out of memory: continue on the CPU
        post({ type: 'note', text: `The graphics card failed (${(err as Error).message.slice(0, 160)}) – continuing on the CPU.` });
        await session!.release().catch(() => undefined);
        device = 'wasm';
        session = await create('wasm');
        const r = await session.run(feeds);
        return r.logits.data as Float32Array;
      }
    };
    let ran = 0, runMs = 0, skipped = 0, tilesDone = 0;
    /** Compute every tile of an engine. */
    const all = async (eng: DsEngine, tick: (done: number, total: number) => void): Promise<EngineResult> => {
      const tiles = eng.tiles;
      // fill the next tile while the GPU works on the current one
      let nextUse = eng.fillTile(tiles[0], bufs[0]);
      for (let i = 0; i < tiles.length; i++) {
        const use = nextUse;
        const ts = performance.now();
        const pending = use ? run(bufs[i & 1]) : null;
        if (i + 1 < tiles.length) nextUse = eng.fillTile(tiles[i + 1], bufs[(i + 1) & 1]);
        if (pending) {
          const out = await pending;
          runMs += performance.now() - ts;
          ran++;
          eng.addTile(tiles[i], out);
        } else {
          skipped++;
          eng.addTile(tiles[i], null);
        }
        tilesDone++;
        tick(i + 1, tiles.length);
      }
      return eng.finish();
    };
    const on = () => ({ device, gpu: device === 'webgpu' ? gpu?.label : undefined });
    const progress = (done: number, total: number) =>
      post({ type: 'progress', phase: 'run', done, total, skipped, ...on(), msPerTile: ran ? runMs / ran : 0 });

    const { data, dims, spacing, origin } = input;
    let box = nonzeroBox(data, dims, spacing, input.roiLo, input.roiHi, origin);
    let res: EngineResult;
    if (model === 'dentalsegmentator') res = await all(new DsEngine({ ...input, roiLo: box.lo, roiHi: box.hi }), progress);
    else {
      const net = (p: typeof plan, b: { lo: Vec3; hi: Vec3 }): EngineNet => ({ plan: p, head, stats: boxStats(data, dims, spacing, b.lo, b.hi, origin) });
      // where the teeth are: the whole region on a coarse grid, its classes every millimetre
      const L = input.label;
      const n = [L.nx * L.gs[0], L.ny * L.gs[1], L.nz * L.gs[2]].map((e) => Math.ceil(e)) as Vec3;
      const mm: Vec3 = [1, 1, 1];
      const coarse = await all(
        new DsEngine({ ...input, roiLo: box.lo, roiHi: box.hi, outLo: box.lo, outHi: box.hi, step: 1, label: { nx: n[0], ny: n[1], nz: n[2], gs: mm } }, net(TEETH_FIND, box)),
        (done, total) => post({ type: 'progress', phase: 'find', done, total, ...on() }),
      );
      for (let i = 0; i < coarse.cls.length; i++) coarse.cls[i] = TEETH_LUT[coarse.cls[i]];
      const found = teethBox(coarse.cls, n, mm);
      if (found) {
        // at least one tile in every direction with real context, inside the region
        const lo = found.lo.map((v, a) => Math.max(v, box.lo[a])) as Vec3, hi = found.hi.map((v, a) => Math.min(v, box.hi[a])) as Vec3;
        box = contextBox(lo, hi, box.lo, box.hi, modelAxes(input.patientAffine, plan.want), 0, plan, -Math.max(...spacing));
      }
      ran = runMs = skipped = 0;
      res = await all(new DsEngine({ ...input, roiLo: box.lo, roiHi: box.hi }, net(plan, box)), progress);
      // the app's classes
      const counts = new Array<number>(256).fill(0);
      for (let i = 0; i < res.cls.length; i++) counts[(res.cls[i] = TEETH_LUT[res.cls[i]])]++;
      joinSplit(res.cls, [L.nx, L.ny, L.nz], L.gs, counts);
      dropCrumbs(res.cls, [L.nx, L.ny, L.nz], L.gs, counts);
      sortCrowns(res.cls, [L.nx, L.ny, L.nz], counts);
      res.counts.splice(0, res.counts.length, ...counts);
    }
    post({ type: 'progress', phase: 'finish' });
    await session.release().catch(() => undefined);
    post(
      { type: 'done', cls: res.cls, margin: res.margin, counts: res.counts, device, seconds: (performance.now() - t0) / 1000, tiles: tilesDone, skipped },
      [res.cls.buffer, res.margin.buffer],
    );
  } catch (err) {
    post({ type: 'error', message: (err as Error).message || String(err) });
  }
};
