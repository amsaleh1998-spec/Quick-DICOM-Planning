// Runs guide jobs in one worker (src/guide/guideWorker.ts), one after the other; a newer job of the
// same kind replaces a waiting one (only the latest settings matter).

import type { GuideJob } from './guideWorker';

type Pending = { job: GuideJob; onProgress: (f: number, stage: string) => void; resolve: (r: unknown) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let nextId = 1;
const queue: Pending[] = [];
let running: Pending | null = null;

function ensure(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./guideWorker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<{ id: number; progress?: number; stage?: string; error?: string; result?: unknown }>) => {
    const p = running;
    if (!p || p.job.id !== e.data.id) return;
    if (e.data.progress !== undefined) return p.onProgress(e.data.progress, e.data.stage ?? '');
    running = null;
    if (e.data.error) p.reject(new Error(e.data.error));
    else p.resolve(e.data.result);
    pump();
  };
  w.onerror = (e) => {
    e.preventDefault();
    const p = running;
    running = null;
    worker = null;
    w.terminate();
    p?.reject(new Error(e.message || 'The guide could not be computed.'));
    pump();
  };
  worker = w;
  return w;
}

function pump() {
  if (running || !queue.length) return;
  running = queue.shift()!;
  ensure().postMessage(running.job);
}

/** Run a job; a waiting job of the same type is dropped (its promise rejects with "replaced"). */
export function runGuideJob<T>(job: GuideJob extends infer J ? (J extends { id: number } ? Omit<J, 'id'> : never) : never, onProgress: (f: number, stage: string) => void = () => {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    for (let i = queue.length - 1; i >= 0; i--)
      if (queue[i].job.type === job.type) {
        queue[i].reject(new Error('replaced'));
        queue.splice(i, 1);
      }
    queue.push({ job: { ...job, id: nextId++ } as GuideJob, onProgress, resolve: resolve as (r: unknown) => void, reject });
    pump();
  });
}

/** A job is running or waiting. */
export const guideBusy = () => !!running || queue.length > 0;
