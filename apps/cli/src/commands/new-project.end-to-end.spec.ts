import { execFile } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';

// Holds a new project against the real registry and the real compiler: the next command, and the commands of its
// workflow. It takes 3.3 GB of toolchain, so it runs only where RATTLEBELL_END_TO_END=1 is set; CONTRIBUTING.md says how.
const isEndToEndRun = process.env['RATTLEBELL_END_TO_END'] === '1';

// The first one may download the toolchain.
const PROJECT_TIMEOUT_MS = 20 * 60 * 1000;

const BELL_PATH = join(import.meta.dirname, '../bell.ts');

// What bell wrote on stdout; another exit status than 0 ends the spec with all it wrote.
const runBell = (params: {
  folderPath: string;
  argv: string[];
  isCi: boolean;
}): Promise<string> =>
{
  return new Promise((resolve, reject) =>
  {
    execFile(
      process.execPath,
      [BELL_PATH, ...params.argv],
      {
        cwd: params.folderPath,
        env: { ...process.env, CI: params.isCi ? 'true' : '' },
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) =>
      {
        if (error === null)
        {
          resolve(stdout);

          return;
        }

        reject(new Error(`bell ${params.argv.join(' ')} failed: ${error.message}\n${stdout}`, { cause: stderr }));
      },
    );
  });
};

const workflowCommands = [['install'], ['build'], ['check'], ['publish', '--dry-run']];

const expectProjectPasses = async (projectFolderPath: string): Promise<void> =>
{
  await runBell({ folderPath: projectFolderPath, argv: ['check'], isCi: false });

  for (const argv of workflowCommands)
  {
    await runBell({ folderPath: projectFolderPath, argv: argv, isCi: true });
  }
};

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
