import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'rattlebell-vscode-start',
    include: ['e2e/**/*.spec.ts'],
    // The first run downloads VS Code.
    testTimeout: 5 * 60 * 1000,
  },
});
