import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/contract', 'packages/archive', 'apps/cli', 'docs'],
  },
});
