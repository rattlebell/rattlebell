import { describe, expect, it } from 'vitest';

import type { BellCommand } from './bell-command.ts';
import type { BellStart } from './bell-start.ts';

import { planBellStart } from './bell-start.ts';

const planSpecStart = (params: { folderPath: string; command?: BellCommand; }): BellStart =>
{
  return planBellStart({
    command: params.command ?? { kind: 'install' },
    registryOrigin: 'https://registry.example',
    folderPath: params.folderPath,
  });
};

describe('planBellStart', () =>
{
  it('gives the same command in two folders two definitions', () =>
  {
    const bellArguments = ['install', '--registry', 'https://registry.example'];

    expect(planSpecStart({ folderPath: '/repo/a' })).toEqual({
      kind: 'ready',
      definition: { type: 'rattlebell', arguments: bellArguments, folderPath: '/repo/a' },
    });
    expect(planSpecStart({ folderPath: '/repo/b' })).toEqual({
      kind: 'ready',
      definition: { type: 'rattlebell', arguments: bellArguments, folderPath: '/repo/b' },
    });
  });

  it('refuses a variable in the folder', () =>
  {
    expect(planSpecStart({ folderPath: '/repo/${command:id}' })).toEqual({ kind: 'holds-variable' });
  });

  it('refuses a variable in the typed package', () =>
  {
    const command: BellCommand = { kind: 'add', packageText: 'acme__http@${env:HOME}' };

    expect(planSpecStart({ folderPath: '/repo', command: command })).toEqual({ kind: 'holds-variable' });
  });

  it('takes a dollar sign and a brace that start no variable', () =>
  {
    expect(planSpecStart({ folderPath: '/repo/$a{b}' })).toMatchObject({ kind: 'ready' });
  });
});
