import { expect, it, vi } from 'vitest';

import { buildRecordingSpecContext } from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';

const loaded = vi.hoisted(() => new Set<string>());

vi.mock('./completion.ts', async (importOriginal) =>
{
  loaded.add('completion');

  return importOriginal();
});

vi.mock('./mutate.ts', async (importOriginal) =>
{
  loaded.add('mutate');

  return importOriginal();
});

it('reads descriptions for help and completion without loading unrelated commands', async () =>
{
  const { context } = buildRecordingSpecContext({ cwd: '/project', answers: [] });

  for (const argv of [['--version'], ['--help'], ['mutate', '--help'], ['completion', '--help']])
  {
    expect((await runSpecBellInContext(context, argv)).exitStatus).toBe(0);
  }

  expect([...loaded]).toEqual([]);

  const run = await runSpecBellInContext(context, ['completion', 'fish']);

  expect(run.exitStatus).toBe(0);
  expect(run.stdout).toContain('--arguments mutate');
  expect([...loaded]).toEqual(['completion']);
});
