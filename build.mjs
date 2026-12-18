import {build} from 'esbuild';
await build({
  entryPoints: ['hosting/worker.mjs'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  outfile: 'dist/server/index.js',
  loader: {'.html': 'text', '.css': 'text', '.client': 'text'},
  legalComments: 'eof'
});
console.log('built dist/server/index.js');
