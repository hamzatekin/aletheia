/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import solid from '@solidjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serviceWorker } from './pwa/vite-plugin.ts';

/** The commit being built, as "2026-12-21 14:05 · a82941b". Settings shows it, to tell which deploy a device runs. */
function appVersion(): string {
  try {
    return execFileSync('git', ['log', '-1', '--date=format:%Y-%m-%d %H:%M', '--abbrev=7', '--format=%cd · %h'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown'; // Built outside a git checkout.
  }
}

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  plugins: [solid(), tailwindcss(), serviceWorker()],
  // Sync API: run `pnpm build && npx wrangler dev` alongside `pnpm dev`.
  server: { proxy: { '/api': 'http://localhost:8787' } },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['src/**/*.test.ts', 'worker/**/*.test.ts'],
    environment: 'node',
    // A stray .only would silently skip every other test.
    allowOnly: false,
  },
});
