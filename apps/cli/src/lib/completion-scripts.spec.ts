import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import type { CommandOptions } from '@rattlebell/contract/commands';

import { COMPLETION_SHELLS, globalCommandOptions } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';

import { toCommandEntry } from '../command.ts';
import { commands } from '../commands/index.ts';
import { formatCompletionScript } from './completion-scripts.ts';

const buildSpecCommandEntry = (params: {
  name: string;
  summary: string;
  options: CommandOptions;
}): CommandEntry =>
{
  return toCommandEntry({
    name: params.name,
    description: {
      group: 'project',
      alias: null,
      summary: params.summary,
      usage: `bell ${params.name}`,
      options: params.options,
      allowPositionals: true,
      guide: { title: 'Frobnicating', slug: 'frobnicating' },
      note: null,
    },
    implementation: {
      run: () =>
      {
        return Promise.resolve({ success: true, value: null });
      },
      blocks: () => [],
    },
  });
};

// A command no generator line names, with an apostrophe in its summary and an option of each kind.
const frobnicateCommand = buildSpecCommandEntry({
  name: 'frobnicate',
  summary: `Frobnicate the project's widgets.`,
  options: {
    force: { type: 'boolean', default: false, description: 'Frobnicate by force.' },
    strict: {
      type: 'boolean',
      default: null,
      description: 'Frobnicate strictly.',
      negatedDescription: 'Frobnicate loosely.',
    },
    level: { type: 'string', default: null, valueName: 'level', description: 'The level of frobnication.' },
  },
});

const tableWithFrobnicate = [...commands, frobnicateCommand];

// The words of the command line up to the cursor, the last one the word being completed; answers COMPREPLY.
const completeInBash = (script: string, words: string[]): string[] =>
{
  const driver = `eval "$BEL_COMPLETION_SCRIPT"
COMP_WORDS=("$@")
COMP_CWORD=$(($# - 1))
_bell_completion
printf '%s\\n' "\${COMPREPLY[@]}"`;
  const run = spawnSync('bash', ['--norc', '--noprofile', '-c', driver, 'bash', ...words], {
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '', BEL_COMPLETION_SCRIPT: script },
  });

  if (run.status !== 0)
  {
    throw new Error(`bash ended with ${String(run.status)}: ${run.stderr}`);
  }

  return run.stdout.split('\n').filter((line) => line !== '');
};

const formatBashScriptOf = (table: CommandEntry[]): string =>
{
  return formatCompletionScript({ shell: 'bash', commands: table, globalOptions: globalCommandOptions });
};

describe('formatCompletionScript', () =>
{
  it.each(COMPLETION_SHELLS)('names every command of bell and every option of each in the %s script', (shell) =>
  {
    const script = formatCompletionScript({ shell: shell, commands: commands, globalOptions: globalCommandOptions });
    const optionNames = [
      ...Object.keys(globalCommandOptions),
      ...commands.flatMap((entry) => Object.keys(entry.description.options)),
    ];

    for (const entry of commands)
    {
      // A command of two words completes as its first word.
      expect(script).toContain(entry.name.split(' ')[0]);
    }

    for (const name of optionNames)
    {
      expect(script).toContain(name);
    }
  });

  it('completes a command the table gains, with no line of the generator naming it', () =>
  {
    const script = formatBashScriptOf(tableWithFrobnicate);

    expect(completeInBash(script, ['bell', 'frob'])).toEqual(['frobnicate']);
    expect(completeInBash(script, ['bell', 'frobnicate', '--'])).toEqual([
      '--json',
      '--verbose',
      '--registry',
      '--help',
      '--version',
      '--force',
      '--strict',
      '--no-strict',
      '--level',
    ]);
    expect(completeInBash(script, ['bell', 'frobnicate', '--level', ''])).toEqual([]);
  });

  it('describes a new command by its summary in zsh and fish, quoted for each', () =>
  {
    const zshScript = formatCompletionScript({
      shell: 'zsh',
      commands: tableWithFrobnicate,
      globalOptions: globalCommandOptions,
    });
    const fishScript = formatCompletionScript({
      shell: 'fish',
      commands: tableWithFrobnicate,
      globalOptions: globalCommandOptions,
    });

    expect(zshScript).toContain(`'frobnicate:Frobnicate the project'\\''s widgets.'`);
    expect(zshScript).toContain(`'--level=:level: '`);
    expect(zshScript).toContain(`'--no-strict'`);
    expect(fishScript).toContain(`--arguments frobnicate --description 'Frobnicate the project\\'s widgets.'`);
    expect(fishScript).toContain(`--condition '__bell_command_is frobnicate' --long-option level --exclusive`);
    expect(fishScript).toContain(`--condition '__bell_command_is frobnicate' --long-option no-strict`);
  });

  it('completes the commands of bell in bash, after a global option and its value too', () =>
  {
    const script = formatBashScriptOf(commands);

    expect(completeInBash(script, ['bell', 'in'])).toEqual(['init', 'install', 'info']);
    expect(completeInBash(script, ['bell', '--registry', 'https://r.test', 'inst'])).toEqual(['install']);
    expect(completeInBash(script, ['bell', '--json', 'pub'])).toEqual(['publish']);
    expect(completeInBash(script, ['bell', '--registry', ''])).toEqual([]);
  });

  it('completes the negative form of a boolean option only where no default stands in for it', () =>
  {
    const script = formatBashScriptOf(commands);

    expect(completeInBash(script, ['bell', 'install', '--no'])).toEqual(['--no-frozen-lockfile']);
    expect(completeInBash(script, ['bell', 'build', '--no'])).toEqual([]);
  });

  it('completes the options of install after its alias i in bash, and offers the alias as no command', () =>
  {
    const script = formatBashScriptOf(commands);

    expect(completeInBash(script, ['bell', 'i', '--no'])).toEqual(['--no-frozen-lockfile']);
    expect(completeInBash(script, ['bell', '--json', 'i', '--fro'])).toEqual(['--frozen-lockfile']);
    expect(completeInBash(script, ['bell', 'i'])).toEqual(['init', 'install', 'info']);
  });

  it('takes the alias i for install in the zsh and fish scripts', () =>
  {
    const zshScript = formatCompletionScript({ shell: 'zsh', commands: commands, globalOptions: globalCommandOptions });
    const fishScript = formatCompletionScript({
      shell: 'fish',
      commands: commands,
      globalOptions: globalCommandOptions,
    });

    expect(zshScript).toContain(`        install|i)
          command_flags=(
            '--frozen-lockfile'`);
    expect(zshScript).not.toContain(`'i:`);
    expect(fishScript).toContain(`--condition '__bell_command_is install i' --long-option frozen-lockfile`);
    expect(fishScript).not.toContain('--arguments i ');
  });

  it('completes the options of a command in fish only after its command word, not after a later argument', () =>
  {
    const fishScript = formatCompletionScript({
      shell: 'fish',
      commands: commands,
      globalOptions: globalCommandOptions,
    });
    const commandFunction = fishScript.slice(
      fishScript.indexOf('function __bell_command\n'),
      fishScript.indexOf('function __bell_needs_command'),
    );

    expect(fishScript).not.toContain('__fish_seen_subcommand_from');
    expect(commandFunction).toContain(`            case --registry
                set -e words[1]
            case '-*'`);
    expect(fishScript).toContain(`function __bell_needs_command
    not __bell_command >/dev/null
end`);
    expect(fishScript).toContain(`--condition '__bell_command_is search' --long-option keyword --exclusive`);
  });

  it('registers the bash completion for every name of the program', () =>
  {
    expect(formatBashScriptOf(commands).split('\n').at(-1)).toBe('complete -F _bell_completion bell b rattlebell');
  });

  it('throws on a name of the table that cannot stand unquoted in a script', () =>
  {
    const brokenCommand = buildSpecCommandEntry({ name: 'Capital words', summary: 'Broken.', options: {} });

    expect(() => formatBashScriptOf([brokenCommand])).toThrow('"Capital"');
  });
});
