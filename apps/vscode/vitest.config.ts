import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'rattlebell-vscode',
    // The spec of e2e starts VS Code, so it runs by the script test:start alone.
    include: ['src/**/*.spec.ts'],
  },
});
