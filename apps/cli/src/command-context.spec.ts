import { expect, it, vi } from 'vitest';

import { commands } from './commands/index.ts';
import { buildProcessContext } from './main.ts';
import { runSpecBell } from './testing/bell-run.ts';
import { createTemporaryFolder } from './testing/temporary-folder.ts';

const loaded = vi.hoisted(() => new Set<string>());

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

it('loads the stores and the registry client only for an invocation that reaches a command', async () =>
{
  const params = {
    commandEntries: commands,
    buildContext: buildProcessContext,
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
  expect(loaded).toEqual(new Set(['registry client', 'compiler store', 'proof system']));
});
