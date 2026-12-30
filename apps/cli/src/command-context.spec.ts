import { expect, it, vi } from 'vitest';

import { commands } from './commands/index.ts';
import { buildProcessContext } from './main.ts';
import { runSpecBell } from './testing/bell-run.ts';
import { createTemporaryFolder } from './testing/temporary-folder.ts';

const loaded = vi.hoisted(() => new Set<string>());

vi.mock('@rattlebell/contract/lockfile', async (importOriginal) =>
{
  loaded.add('lockfile schema');

  return importOriginal();
});

vi.mock('@rattlebell/contract/manifest', async (importOriginal) =>
{
  loaded.add('manifest schema');

  return importOriginal();
});

vi.mock('@rattlebell/contract/client', async (importOriginal) =>
{
  loaded.add('registry client');

  return importOriginal();
});

vi.mock('./lib/compiler-store.ts', async (importOriginal) =>
{
  loaded.add('compiler store');

  return importOriginal();
});

vi.mock('./toolchain/proof-system.ts', async (importOriginal) =>
{
  loaded.add('proof system');

  return importOriginal();
});

it('loads the project schemas, stores and registry client only when a command needs them', async () =>
{
  const cwd = await createTemporaryFolder();
  const params = {
    commandEntries: commands,
    buildContext: buildProcessContext,
    getWorkingFolder: () => cwd,
    env: { RATTLEBELL_HOME: await createTemporaryFolder() },
  };

  for (const argv of [['--version'], ['--help'], ['install', '--help']])
  {
    expect((await runSpecBell({ ...params, argv: argv })).exitStatus).toBe(0);
  }

  expect((await runSpecBell({ ...params, argv: ['--registry', 'no-url'] })).exitStatus).toBe(1);
  expect([...loaded]).toEqual([]);

  const run = await runSpecBell({ ...params, argv: ['completion', 'fish', '--offline'] });

  expect(run.exitStatus).toBe(0);
  expect(run.stdout).toContain('--arguments mutate');
  expect([...loaded]).toEqual([]);

  const names = await runSpecBell({ ...params, argv: ['completion', '--list', 'scripts'] });

  expect(names).toEqual({ exitStatus: 0, stdout: '', stderr: '' });
  expect(loaded).toEqual(new Set(['manifest schema']));

  // A command that uses both project files. Leave out the name so it stops before reading the current folder.
  expect((await runSpecBell({ ...params, argv: ['why', '--offline'] })).exitStatus).toBe(1);
  expect(loaded).toEqual(new Set(['registry client', 'compiler store', 'lockfile schema', 'manifest schema']));

  // Listing programs shares the run command with builds, but needs no compiler.
  expect((await runSpecBell({ ...params, argv: ['run', '--list', '--offline'] })).exitStatus).toBe(1);
  expect(loaded.has('proof system')).toBe(false);

  // The oldest compiler that runs tests is a property of the proof system.
  expect((await runSpecBell({ ...params, argv: ['test', '--offline'] })).exitStatus).toBe(1);
  expect(loaded.has('proof system')).toBe(true);
});
