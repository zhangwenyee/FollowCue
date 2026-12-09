import { build } from 'vite';
import { existsSync, rmSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(rootDir, 'dist-tv');

async function buildTvBundle() {
  if (existsSync(outDir)) {
    rmSync(outDir, { recursive: true, force: true });
  }

  await build({
    root: rootDir,
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2020',
      minify: 'esbuild',
      lib: {
        entry: resolve(rootDir, 'src/tv/index.ts'),
        name: 'FollowCueTVBundle',
        formats: ['iife'],
        fileName: () => 'followcue-tv.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  const bundlePath = resolve(outDir, 'followcue-tv.js');
  const sizeKb = (statSync(bundlePath).size / 1024).toFixed(1);
  console.log(`\n✅ FollowCue TV bundle built successfully: dist-tv/followcue-tv.js (${sizeKb} KB)`);
}

buildTvBundle().catch((err) => {
  console.error(err);
  process.exit(1);
});
