import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Test against the CLI source so the MCP suite does not need a prior build.
    alias: { '@x1991/toggle-cli': fileURLToPath(new URL('../cli/src/index.ts', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
