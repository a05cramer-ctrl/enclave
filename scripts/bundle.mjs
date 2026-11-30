// npm run bundle -> public/assets/app.js, public/assets/shell.js, public/assets/llm-worker.js, api/rpc.js, api/stats.js
import { build } from 'esbuild';
const common = { bundle: true, minify: true, sourcemap: false, logLevel: 'info', legalComments: 'none' };

await build({
  ...common, entryPoints: { app: 'src/main.js' }, outdir: 'public/assets', format: 'esm', platform: 'browser', target: ['es2022'],
  inject: ['src/shims.js'], define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"' },
});
await build({
  ...common, entryPoints: { shell: 'src/shell.js' }, outdir: 'public/assets', format: 'iife', platform: 'browser', target: ['es2020'],
});
await build({
  ...common, entryPoints: { 'llm-worker': 'src/llm-worker.js' }, outdir: 'public/assets', format: 'esm', platform: 'browser', target: ['es2022'],
  define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"' },
  external: ['url', 'fs', 'path', 'crypto', 'perf_hooks', 'ws'],
});
for (const fn of ['rpc', 'stats']) {
  await build({ ...common, minify: false, entryPoints: [`functions-src/${fn}.js`], outfile: `api/${fn}.js`, platform: 'node', format: 'cjs', target: ['node20'] });
}
