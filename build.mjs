import { build } from 'esbuild';
import { cp, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await build({
  entryPoints: {
    renderer: 'src/renderer/renderer.js',
    'editor.worker': 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js',
  },
  bundle: true,
  minify: true,
  format: 'iife',
  loader: { '.ttf': 'file' },
  outdir: 'dist',
  logLevel: 'warning',
});
await cp('src/renderer/index.html', 'dist/index.html');
await cp('src/renderer/logo.svg', 'dist/logo.svg');
