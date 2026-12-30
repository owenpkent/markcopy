// Bundles the Node-side extension host code -> dist/extension.js, and the
// worker the file-information previews read untrusted files in ->
// dist/fileInfoWorker.js (started by src/isolate.ts; it has no editor API).
const esbuild = require('esbuild');
const { recordBundled } = require('./scripts/third-party-notices');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

async function main() {
  const ctx = await esbuild.context({
    entryPoints: { extension: 'src/extension.ts', fileInfoWorker: 'src/fileInfoWorker.ts' },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    outdir: 'dist',
    external: ['vscode'], // provided by VS Code at runtime; never bundle
    metafile: true, // which packages went in, for THIRD-PARTY-NOTICES.txt
  });
  if (watch) {
    await ctx.watch();
    console.log('[esbuild] watching extension host...');
  } else {
    const result = await ctx.rebuild();
    await ctx.dispose();
    recordBundled('host', [result.metafile]);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
