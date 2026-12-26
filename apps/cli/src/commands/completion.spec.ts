import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { COMPLETION_SHELLS, globalCommandOptions } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';
import type { CompletionResult } from './completion.ts';

import { formatCompletionScript } from '../lib/completion-scripts.ts';
import { getSpecError } from '../testing/bell-result.ts';
import { buildRecordingSpecContext } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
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

  it.each(COMPLETION_SHELLS)('prints the script of %s byte for byte and nothing beside it in both forms', (shell) =>
  {
    const command = buildCompletionCommand(() => commands);
    const script = formatCompletionScript({ shell: shell, commands: commands, globalOptions: globalCommandOptions });

    expect(drawSpecResult(command, { shell: shell, script: script })).toEqual({
      person: `${script}\n`,
      plain: `${script}\n`,
    });
  });

  it.each([
    { positionals: [], given: 'no shell' },
    { positionals: ['tcsh'], given: '"tcsh"' },
    { positionals: ['bash', 'zsh'], given: '"bash zsh"' },
  ])('refuses $given, naming the shells it takes', async (params) =>
  {
    const error = getSpecError(await runCompletion(() => commands, params.positionals));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toBe(`bell completion takes one shell, bash, zsh, or fish, and got ${params.given}.`);
    expect(error.fix).toContain('bell completion <bash|zsh|fish>');
  });
});
