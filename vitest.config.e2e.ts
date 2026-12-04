import { defineConfig } from 'vitest/config';
import swc from 'unplugin-swc';

// SWC instead of Vite's default esbuild transform: esbuild can't emit
// decorator metadata, and Nest's constructor injection depends on it.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    exclude: ['node_modules', 'dist'],
    // One file at a time: the files share one database, and some tests count rows.
    fileParallelism: false,
  },
});
