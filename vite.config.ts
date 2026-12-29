import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Plugin, defineConfig } from 'vite';

/**
 * ONNX Runtime Web (automatic segmentation) is loaded at run time from ./ort/ – copied as-is
 * from node_modules so its WebAssembly glue can find the .wasm and its worker threads.
 */
const ORT_DIR = fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/', import.meta.url));
const ORT_FILES = ['ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];

function ortRuntime(): Plugin {
  return {
    name: 'ort-runtime',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = req.url?.match(/\/ort\/([\w.-]+?)(\?.*)?$/);
        if (!m || !ORT_FILES.includes(m[1])) return next();
        res.setHeader('Content-Type', m[1].endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        res.end(readFileSync(ORT_DIR + m[1]));
      });
    },
    generateBundle() {
      for (const f of ORT_FILES) this.emitFile({ type: 'asset', fileName: `ort/${f}`, source: readFileSync(ORT_DIR + f) });
    },
  };
}

/**
 * build.json: this build's version and every file it is made of, with its size and whether it loads
 * when the app starts (the pages' own scripts and styles) or later, on demand (features, workers,
 * image codecs, the PDF report, the AI runtime, the tooth library). The service worker keeps only
 * the current build's files; Settings → offline use downloads the on-demand ones. The version is
 * also written into sw.js, so every deploy is a new service worker.
 */
function buildManifest(): Plugin {
  let outDir = 'dist';
  let version = 'dev';
  return {
    name: 'build-manifest',
    enforce: 'post',
    apply: 'build',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
    },
    generateBundle(_o, bundle) {
      const size = (f: (typeof bundle)[string]) =>
        f.type === 'chunk' ? Buffer.byteLength(f.code) : typeof f.source === 'string' ? Buffer.byteLength(f.source) : f.source.byteLength;
      // what the pages load at start: their entry scripts, what those import statically, their styles
      const start = new Set<string>();
      const visit = (name: string) => {
        if (start.has(name)) return;
        start.add(name);
        const f = bundle[name];
        if (f?.type !== 'chunk') return;
        f.imports.forEach(visit);
        const meta = (f as { viteMetadata?: { importedCss: Set<string>; importedAssets: Set<string> } }).viteMetadata;
        meta?.importedCss.forEach((c) => start.add(c));
        meta?.importedAssets.forEach((a) => start.add(a));
      };
      for (const f of Object.values(bundle)) if (f.type === 'chunk' && f.isEntry) visit(f.fileName);
      const files = Object.values(bundle)
        .filter((f) => !f.fileName.endsWith('.html'))
        .map((f) => ({ path: f.fileName, bytes: size(f), demand: !start.has(f.fileName) }));
      // the tooth library (waxup), from public/: loaded on demand too
      const lib = fileURLToPath(new URL('./public/library/', import.meta.url));
      if (existsSync(lib)) for (const n of readdirSync(lib)) files.push({ path: `library/${n}`, bytes: statSync(join(lib, n)).size, demand: true });
      files.sort((a, b) => a.path.localeCompare(b.path));
      version = createHash('sha256')
        .update(files.map((f) => `${f.path}:${f.bytes}`).join('\n'))
        .digest('hex')
        .slice(0, 12);
      // the AI models (public/models/*): offered on their own, with their size
      const mdir = fileURLToPath(new URL('./public/models/', import.meta.url));
      const model = (existsSync(mdir) ? readdirSync(mdir) : []).flatMap((m) =>
        readdirSync(join(mdir, m))
          .filter((n) => !n.endsWith('.md') && n !== 'LICENSE')
          .map((n) => ({ path: `models/${m}/${n}`, bytes: statSync(join(mdir, m, n)).size })),
      );
      // the app's version (package.json) and the build's date, shown with the offline copy
      const app = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')).version as string;
      const built = new Date().toISOString().slice(0, 10);
      this.emitFile({ type: 'asset', fileName: 'build.json', source: JSON.stringify({ version, app, built, files, model }) });
    },
    closeBundle() {
      const sw = join(outDir, 'sw.js');
      if (existsSync(sw)) writeFileSync(sw, readFileSync(sw, 'utf8').replace('__QDP_BUILD__', version));
    },
  };
}

// Relative base so the built app works from any sub-path (e.g. GitHub Pages)
// or straight from the file system. Two pages: the desktop app and the
// simplified phone version (index.html redirects phones to it).
export default defineConfig({
  base: './',
  plugins: [ortRuntime(), buildManifest()],
  // decode workers lazy-load their WASM codecs (needs ES-module workers)
  worker: { format: 'es' },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        mobile: fileURLToPath(new URL('./mobile.html', import.meta.url)),
      },
    },
  },
});
