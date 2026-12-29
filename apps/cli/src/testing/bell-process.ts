import { join } from 'node:path';

import { buildChildProcessEnv, runChildProcess } from '@rattlebell/child-process/child-process';

import type { ProgramCommand } from '../update-notice/notice.ts';

import { readProcessEnvironment } from '../lib/process-environment.ts';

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

export type SpecBellEnd = {
  exitStatus: number | null;
  // The outcome of --json.
  outcome: unknown;
  // The events of --json.
  events: unknown[];
};

// Runs a command with --json, and ends the spec where it writes anything but its JSON.
export const runSpecBellProcess = async (params: {
  folderPath: string;
  argv: string[];
  registryUrl: string;
  // The folder of the store and the toolchains; null takes the one a person has.
  homeFolderPath: string | null;
}): Promise<SpecBellEnd> =>
{
  const lines: Record<'stdout' | 'stderr', string[]> = { stdout: [], stderr: [] };
  const env = {
    ...buildChildProcessEnv(readProcessEnvironment()),
    RATTLEBELL_REGISTRY: params.registryUrl,
    RATTLEBELL_UPDATE_NOTICE: 'off',
    // In CI an install takes a frozen lockfile.
    CI: '',
  };
  const homeFolderPath = params.homeFolderPath ?? process.env['RATTLEBELL_HOME'];
  const end = await runChildProcess({
    command: [...specBellCommand, '--json', ...params.argv],
    folderPath: params.folderPath,
    env: homeFolderPath === undefined ? env : { ...env, RATTLEBELL_HOME: homeFolderPath },
    timeout: null,
    onLine: (stream, line) => lines[stream].push(line),
  });

  return {
    exitStatus: end.kind === 'exited' ? end.exitCode : null,
    outcome: JSON.parse(lines.stdout.join('\n')) as unknown,
    events: lines.stderr.map((line) => JSON.parse(line) as unknown),
  };
};
