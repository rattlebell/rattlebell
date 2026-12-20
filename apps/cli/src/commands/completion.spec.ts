import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { globalCommandOptions } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';
import type { CompletionResult } from './completion.ts';

import { formatCompletionScript } from '../lib/completion-scripts.ts';
import { buildRecordingSpecContext } from '../testing/command-context.ts';
import { buildCompletionCommand } from './completion.ts';
import { commands } from './index.ts';

const runCompletion = (
  getCommands: () => CommandEntry[],
  positionals: string[],
): Promise<BellResult<CompletionResult>> =>
{
  const run = buildRecordingSpecContext({ cwd: '/project', answers: [] });

  return buildCompletionCommand(getCommands).run({ options: {}, positionals: positionals }, run.context);
};

describe('completionCommand', () =>
{
  it('prints the script of the shell for the table it reads when it runs', async () =>
  {
    let table: CommandEntry[] = [];
    const command = buildCompletionCommand(() => table);
    const run = buildRecordingSpecContext({ cwd: '/project', answers: [] });
    table = commands;

    const outcome = await command.run({ options: {}, positionals: ['zsh'] }, run.context);
    const script = formatCompletionScript({ shell: 'zsh', commands: commands, globalOptions: globalCommandOptions });

    expect(outcome).toEqual({ success: true, value: { shell: 'zsh', script: script } });
    expect(run.requestedUrls).toEqual([]);
  });

  it('completes bell completion itself from the table of bell', async () =>
  {
    const outcome = await runCompletion(() => commands, ['fish']);

    expect(outcome.success && outcome.value.script).toContain('--arguments completion');
  });

  it('prints the script alone as its text', () =>
  {
    const command = buildCompletionCommand(() => commands);

    expect(command.text({ shell: 'bash', script: 'the script' })).toBe('the script');
  });

  it.each([
    { positionals: [], given: 'no shell' },
    { positionals: ['tcsh'], given: '"tcsh"' },
    { positionals: ['bash', 'zsh'], given: '"bash zsh"' },
  ])('refuses $given, naming the shells it takes', async (params) =>
  {
    const outcome = await runCompletion(() => commands, params.positionals);

    if (outcome.success)
    {
      throw new Error('bell completion took the shell it should refuse');
    }

    expect(outcome.error.code).toBe('invalid-request');
    expect(outcome.error.message).toBe(`bell completion takes one shell, bash, zsh, or fish, and got ${params.given}.`);
    expect(outcome.error.fix).toContain('bell completion <bash|zsh|fish>');
  });
});
