import { join } from 'node:path';

import type { ProgramCommand } from '../update-notice/notice.ts';

const bundlePath = process.env['SPEC_BELL_PATH'];

// The lowest Node.js the CLI takes, 22.15, starts a TypeScript file with the first flag alone, and warns about it on
// stderr without the second.
const sourceArguments = [
  '--experimental-strip-types',
  '--disable-warning=ExperimentalWarning',
  join(import.meta.dirname, '../bell.ts'),
];

// Starts the bell of this checkout as a process of its own, or the bundle SPEC_BELL_PATH names, such as an installed
// one, as its launcher does.
export const specBellCommand: ProgramCommand = [
  process.execPath,
  ...(bundlePath === undefined ? sourceArguments : [bundlePath]),
];
