import { execFile } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { WORKFLOW_TEXT } from '../scaffold/workflow.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';

// Holds a new project against the real registry and the real compiler: the next command, the format of its sources, and
// the commands of its workflow. It takes 3.3 GB of toolchain, so it runs only where RATTLEBELL_END_TO_END=1 is set; CONTRIBUTING.md says how.
const isEndToEndRun = process.env['RATTLEBELL_END_TO_END'] === '1';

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

// A publish of a tag would publish, so a publish stays only as a dry run.
const isPublishWithoutDryRun = (argv: string[]): boolean => argv.includes('publish') && !argv.includes('--dry-run');

// The bell commands of the workflow, in order, that CI runs.
const workflowCommands = WORKFLOW_TEXT.split('\n')
  .map((line) => line.trim())
  .filter((line) => line.startsWith('run: bell '))
  .map((line) => line.slice('run: bell '.length).split(' '))
  .filter((argv) => !isPublishWithoutDryRun(argv));

const expectProjectPasses = async (projectFolderPath: string): Promise<void> =>
{
  await runBell({ folderPath: projectFolderPath, argv: ['check'], isCi: false });
  await runBell({ folderPath: projectFolderPath, argv: ['fmt', '--check'], isCi: false });

  for (const argv of workflowCommands)
  {
    await runBell({ folderPath: projectFolderPath, argv: argv, isCi: true });
  }
};

describe('the commands of the workflow', () =>
{
  it('finds the bell commands that the workflow runs', () =>
  {
    expect(workflowCommands).not.toHaveLength(0);
  });
});

describe.runIf(isEndToEndRun)('a new project with the real toolchain', () =>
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
