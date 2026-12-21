import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/contract',
      'packages/archive',
      'packages/child-process',
      'packages/release',
      'apps/cli',
      'apps/checker',
      'docs',
    ],
  },
});
