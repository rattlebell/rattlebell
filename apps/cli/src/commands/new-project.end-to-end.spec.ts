import { execFile } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { specWorkflowCommands } from '../scaffold/workflow-commands.fixtures.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';

// Holds a new project against the real registry and the real compiler: bell check, the format of its sources, and the
// commands of its workflow.

// The first one may download the toolchain.
const PROJECT_TIMEOUT_MS = 20 * 60 * 1000;

const BELL_PATH = join(import.meta.dirname, '../bell.ts');

// What bell wrote on stdout. Another exit status than 0 rejects with the error of execFile, which holds
// that output and stderr.
const runBell = async (params: {
  folderPath: string;
  argv: string[];
  isCi: boolean;
}): Promise<string> =>
{
  const { stdout } = await promisify(execFile)(process.execPath, [BELL_PATH, ...params.argv], {
    cwd: params.folderPath,
    env: { ...process.env, CI: params.isCi ? 'true' : '' },
    maxBuffer: 64 * 1024 * 1024,
  });

  return stdout;
};

const expectProjectPasses = async (projectFolderPath: string): Promise<void> =>
{
  await runBell({ folderPath: projectFolderPath, argv: ['check'], isCi: false });
  await runBell({ folderPath: projectFolderPath, argv: ['fmt', '--check'], isCi: false });

  for (const argv of specWorkflowCommands)
  {
    await runBell({ folderPath: projectFolderPath, argv: argv, isCi: true });
  }
};

describe('a new project with the real toolchain', () =>
{
  it('passes bell check and its workflow after bell new', { timeout: PROJECT_TIMEOUT_MS }, async () =>
  {
    const folderPath = await createTemporaryFolder();

    await runBell({ folderPath: folderPath, argv: ['new', '@acme/my_library'], isCi: false });

    await expectProjectPasses(join(folderPath, 'acme__my_library'));
  });

  it('passes them and prints its line after bell new --bin', { timeout: PROJECT_TIMEOUT_MS }, async () =>
  {
    const folderPath = await createTemporaryFolder();
    const projectFolderPath = join(folderPath, 'my_program');

    await runBell({ folderPath: folderPath, argv: ['new', '--bin', 'my_program'], isCi: false });

    await expectProjectPasses(projectFolderPath);
    expect(await runBell({ folderPath: projectFolderPath, argv: ['run'], isCi: false })).toContain('Twice 21 is 42.');
  });

  it('passes them after bell init in an empty folder', { timeout: PROJECT_TIMEOUT_MS }, async () =>
  {
    const projectFolderPath = join(await createTemporaryFolder(), 'my_thing');

    await mkdir(projectFolderPath);
    await runBell({ folderPath: projectFolderPath, argv: ['init'], isCi: false });

    expect(await readdir(projectFolderPath)).toContain('AGENTS.md');
    await expectProjectPasses(projectFolderPath);
  });
});
