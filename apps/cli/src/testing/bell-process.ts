import { join } from 'node:path';

// Starts the bell of this checkout as a process of its own, or the bundle SPEC_BELL_PATH names, such as an installed
// one. The lowest Node.js the CLI takes, 22.15, starts a TypeScript file with the flag alone.
export const specBellCommand: string[] = [
  process.execPath,
  '--experimental-strip-types',
  process.env['SPEC_BELL_PATH'] ?? join(import.meta.dirname, '../bell.ts'),
];
