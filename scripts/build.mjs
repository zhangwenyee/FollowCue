import { build } from 'vite';
import { cpSync, rmSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(rootDir, 'dist');

async function buildExtension() {
  if (existsSync(distDir)) {
    rmSync(distDir, { recursive: true, force: true });
  }

  // 1. Build Extension UI pages (Popup & Options) + copy public/ assets
  await build({
    root: rootDir,
    base: './',
    publicDir: 'public',
    esbuild: {
      jsx: 'automatic',
      jsxImportSource: 'preact',
    },
    build: {
      outDir: distDir,
      emptyOutDir: true,
      sourcemap: false,
      rollupOptions: {
        input: {
          popup: resolve(rootDir, 'popup.html'),
          options: resolve(rootDir, 'options.html'),
        },
      },
    },
  });

  // 2. Build self-contained scripts for MV3 (Background, Content, MainWorldBridge)
  const scriptEntries = [
    {
      name: 'FollowCueBackground',
      entry: resolve(rootDir, 'src/background/index.ts'),
      fileName: 'background.js',
      format: 'esm',
    },
    {
      name: 'FollowCueContent',
      entry: resolve(rootDir, 'src/content/index.ts'),
      fileName: 'content.js',
      format: 'iife',
    },
    {
      name: 'FollowCueMainBridge',
      entry: resolve(rootDir, 'src/content/mainWorldBridge.ts'),
      fileName: 'mainWorldBridge.js',
      format: 'iife',
    },
  ];

  for (const item of scriptEntries) {
    await build({
      root: rootDir,
      publicDir: false,
      build: {
        outDir: distDir,
        emptyOutDir: false,
        sourcemap: false,
        lib: {
          entry: item.entry,
          name: item.name,
          formats: [item.format === 'esm' ? 'es' : 'iife'],
          fileName: () => item.fileName,
        },
        rollupOptions: {
          output: {
            inlineDynamicImports: true,
          },
        },
      },
    });
  }

  console.log('\n✅ FollowCue extension built successfully into dist/');
}

buildExtension().catch((err) => {
  console.error(err);
  process.exit(1);
});
