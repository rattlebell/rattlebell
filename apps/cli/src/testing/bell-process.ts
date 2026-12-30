import type { SpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import type { RequestListener } from 'node:http';

import { join } from 'node:path';

import { buildChildProcessEnv, gatherChildProcess } from '@rattlebell/child-process/child-process';
import { startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';

import type { ProgramCommand } from '../update-notice/notice.ts';

import { readProcessEnvironment } from '../lib/process-environment.ts';

const bundlePath = process.env['SPEC_BELL_PATH'];

// The lowest Node.js the CLI takes, 22.15, starts a TypeScript file with the first flag alone, and warns about it on
// stderr without the second.
const buildSourceCommand = (filePath: string): ProgramCommand =>
{
  return [process.execPath, '--experimental-strip-types', '--disable-warning=ExperimentalWarning', filePath];
};

// Starts the bell of this checkout as a process of its own, or the bundle SPEC_BELL_PATH names, such as an installed
// one, as its launcher does.
export const specBellCommand: ProgramCommand = bundlePath === undefined
  ? buildSourceCommand(join(import.meta.dirname, '../bell.ts'))
  : [process.execPath, bundlePath];

// Starts bell mcp with the tools of mcp-server-process.ts in place of its own.
export const specMcpServerCommand: ProgramCommand = buildSourceCommand(
  join(import.meta.dirname, 'mcp-server-process.ts'),
);

type SpecBellEnd = {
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
  const env = {
    ...buildChildProcessEnv(readProcessEnvironment()),
    // Even commands kept with -g stay in the temporary home of the test.
    ...(params.homeFolderPath === null ? {} : { RATTLEBELL_BIN_DIR: join(params.homeFolderPath, 'bin') }),
    RATTLEBELL_REGISTRY: params.registryUrl,
    RATTLEBELL_UPDATE_NOTICE: 'off',
    // In CI an install takes a frozen lockfile.
    CI: '',
  };
  const homeFolderPath = params.homeFolderPath ?? process.env['RATTLEBELL_HOME'];
  const run = await gatherChildProcess({
    command: [...specBellCommand, '--json', ...params.argv],
    folderPath: params.folderPath,
    env: homeFolderPath === undefined ? env : { ...env, RATTLEBELL_HOME: homeFolderPath },
    timeout: null,
  });

  return {
    exitStatus: run.outcome.kind === 'exited' ? run.outcome.exitCode : null,
    outcome: JSON.parse(run.outputText) as unknown,
    events: run.errorLines.map((line) => JSON.parse(line) as unknown),
  };
};

export type SpecBellProject = {
  folderPath: string;
  requestPaths: () => string[];
  publish: SpecRegistry['publish'];
  runBell: (argv: string[]) => Promise<SpecBellEnd>;
};

// The project in the folder beside a registry of this machine, with bell as a process of its own.
export const openSpecBellProject = async (params: {
  folderPath: string;
  homeFolderPath: string | null;
  // Of the registry at the start, by path.
  answers: Record<string, RequestListener>;
  // Of every other path; left out, the registry knows none.
  answerOtherPath?: RequestListener;
}): Promise<SpecBellProject> =>
{
  const registry = await startSpecRegistry(params.answers, params.answerOtherPath);

  return {
    folderPath: params.folderPath,
    requestPaths: () => registry.requests.map((request) => request.path),
    publish: registry.publish,
    runBell: (argv) =>
    {
      return runSpecBellProcess({
        folderPath: params.folderPath,
        argv: argv,
        registryUrl: registry.url,
        homeFolderPath: params.homeFolderPath,
      });
    },
  };
};
