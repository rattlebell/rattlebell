import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import type { CommandDescription, CommandOptions } from '@rattlebell/contract/commands';

import { skipWithoutPosixShell } from '@rattlebell/child-process/program.fixtures';
import { commandCatalogue, COMPLETION_SHELLS, globalCommandOptions } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';

import { toCommandEntry } from '../command.ts';
import { formatCompletionScript } from './completion-scripts.ts';

// A script reads the name and the description of a command alone, so no command here does anything.
const buildIdleCommandEntry = (name: string, description: CommandDescription): CommandEntry =>
{
  return toCommandEntry({
    name: name,
    description: description,
    implementation: {
      run: () =>
      {
        return Promise.resolve({ success: true, value: null });
      },
      blocks: () => [],
    },
  });
};

const commands = Object.entries(commandCatalogue).map(([name, description]) =>
{
  return buildIdleCommandEntry(name, description);
});

const buildSpecCommandEntry = (params: {
  name: string;
  summary: string;
  options: CommandOptions;
  programArgumentsStart?: 'first-argument';
}): CommandEntry =>
{
  const description: CommandDescription = {
    group: 'project',
    alias: null,
    summary: params.summary,
    usage: `bell ${params.name}`,
    options: params.options,
    allowPositionals: true,
    guide: { title: 'Frobnicating', slug: 'frobnicating' },
    note: null,
  };

  if (params.programArgumentsStart !== undefined)
  {
    description.programArgumentsStart = params.programArgumentsStart;
  }

  return buildIdleCommandEntry(params.name, description);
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

// A command whose first argument names a program, which takes everything behind it.
const launchCommand = buildSpecCommandEntry({
  name: 'launch',
  summary: 'Launch a program of a package.',
  options: {
    bin: { type: 'string', default: null, valueName: 'program', description: 'The program.' },
    yes: { type: 'boolean', default: false, description: 'Ask nothing.' },
  },
  programArgumentsStart: 'first-argument',
});

const tableWithLaunch = [...commands, launchCommand];

// The words of the command line up to the cursor, the last one the word being completed; answers COMPREPLY. As bash
// does, COMP_WORDS breaks a word at each = : and @.
const completeInBash = (script: string, words: string[]): string[] =>
{
  skipWithoutPosixShell();

  const driver = `eval "$BEL_COMPLETION_SCRIPT"
COMP_LINE="$BEL_COMPLETION_LINE"
COMP_POINT=\${#COMP_LINE}
COMP_WORDS=("$@")
COMP_CWORD=$(($# - 1))
_bell_completion
printf '%s\\n' "\${COMPREPLY[@]}"`;
  const brokenWords = words.flatMap((word) =>
  {
    return word === '' ? [word] : word.split(/([=:@]+)/u).filter((part) => part !== '');
  });
  const run = spawnSync('bash', ['--norc', '--noprofile', '-c', driver, 'bash', ...brokenWords], {
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'] ?? '',
      BEL_COMPLETION_SCRIPT: script,
      BEL_COMPLETION_LINE: words.join(' '),
    },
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

const isShellInstalled = (shell: string): boolean =>
{
  return spawnSync(shell, ['-c', 'exit 0']).status === 0;
};

// Answers what a shell prints for the line up to the cursor, by a driver that reads both from its environment.
const runShellDriver = (params: {
  shell: 'zsh' | 'fish';
  shellArguments: string[];
  driver: string;
  line: string;
}): string =>
{
  const run = spawnSync(params.shell, [...params.shellArguments, '-c', params.driver], {
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'] ?? '',
      TERM: 'xterm',
      BEL_COMPLETION_SCRIPT: formatCompletionScript({
        shell: params.shell,
        commands: commands,
        globalOptions: globalCommandOptions,
      }),
      BEL_COMPLETION_LINE: params.line,
    },
    timeout: 20_000,
  });

  if (run.status !== 0)
  {
    throw new Error(`${params.shell} ended with ${String(run.status)}: ${run.stderr}`);
  }

  return run.stdout;
};

const completeInFish = (line: string): string[] =>
{
  const output = runShellDriver({
    shell: 'fish',
    shellArguments: ['--no-config'],
    driver: 'printf %s $BEL_COMPLETION_SCRIPT | source; complete -C $BEL_COMPLETION_LINE',
    line: line,
  });

  // Behind a tab stands the description.
  return output.split('\n').flatMap((row) => row === '' ? [] : [row.split('\t')[0] ?? row]);
};

// The completion of zsh runs only in its line editor, so an interactive zsh in a pseudo terminal lists the choices. The
// first marker is its prompt, since the terminal itself would take ^U of a line sent before the editor runs. The quotes
// in a marker keep the echo of its command from matching it.
const completeInZsh = (line: string): string[] =>
{
  const output = runShellDriver({
    shell: 'zsh',
    shellArguments: ['-f'],
    driver: `zmodload zsh/zpty
zpty bell zsh -f -i
zpty -w bell 'autoload -Uz compinit; compinit -u -D; eval "$BEL_COMPLETION_SCRIPT"; LISTMAX=1000; bindkey "^I" list-choices; PROMPT=REA""DY'
zpty -r -m bell output '*READY*'
zpty -w bell "$BEL_COMPLETION_LINE"$'\\t\\x15print LIS""TED'
zpty -r -m bell output '*LISTED*'
print -r -- "$output"
zpty -d bell`,
    line: line,
  });
  // The list stands between the code that clears the screen below the line and the next code.
  const list = output.split('\r\n\x1b[J')[1]?.split('\x1b')[0] ?? '';

  return list.split(/\s+/u).filter((word) => word !== '');
};

const completersByShell = {
  bash: (line: string) => completeInBash(formatBashScriptOf(commands), line.split(' ')),
  zsh: completeInZsh,
  fish: completeInFish,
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
            '--frozen-lockfile'
            '--no-frozen-lockfile'
            '(-g --global)-g'
            '(-g --global)--global'`);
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

    expect(fishScript).not.toContain('__fish_seen_subcommand_from');
    expect(fishScript).toContain(`    __bell_skip_flags '--registry' $words
end`);
    expect(fishScript).toContain(`function __bell_needs_command
    not __bell_command_words >/dev/null
end`);
    expect(fishScript).toContain(`--condition '__bell_command_is search' --long-option keyword --exclusive`);
  });

  it.each([
    { words: ['bell', 'launch', '--b'], offered: ['--bin'] },
    { words: ['bell', 'launch', '--bin', ''], offered: [] },
    { words: ['bell', 'launch', '--bin', 'serve', '--y'], offered: ['--yes'] },
    { words: ['bell', 'launch', '--bin=serve', '--y'], offered: ['--yes'] },
    { words: ['bell', '--json', 'launch', '--registry', 'https://r.test', '--js'], offered: ['--json'] },
    { words: ['bell', 'launch', 'ratwc', '--'], offered: [] },
    { words: ['bell', 'launch', '--bin', 'serve', '@acme/http@1.2.0', '--'], offered: [] },
    { words: ['bell', 'launch', '--', '--'], offered: [] },
    { words: ['bell', 'run', '--js'], offered: ['--json'] },
    { words: ['bell', 'run', '--', '--'], offered: [] },
    { words: ['bell', 'run', '--release', 'serve', '--'], offered: [] },
    { words: ['bell', 'search', 'http', '--js'], offered: ['--json'] },
  ])('offers $offered in bash for $words, no option where a program reads its arguments', (testCase) =>
  {
    expect(completeInBash(formatBashScriptOf(tableWithLaunch), testCase.words)).toEqual(testCase.offered);
  });

  it('ends the options at the first argument in zsh and fish only for a command that hands on the rest', () =>
  {
    const zshScript = formatCompletionScript({
      shell: 'zsh',
      commands: tableWithLaunch,
      globalOptions: globalCommandOptions,
    });
    const fishScript = formatCompletionScript({
      shell: 'fish',
      commands: tableWithLaunch,
      globalOptions: globalCommandOptions,
    });

    const handingCommands = tableWithLaunch.filter((entry) =>
    {
      return entry.description.programArgumentsStart !== undefined;
    });

    expect(zshScript.match(/flags_end=/gu)).toHaveLength(handingCommands.length);
    expect(zshScript).toContain(`            '--yes'
          )
          flags_end=(-A '-*')`);
    expect(zshScript).toContain('_arguments -S $flags_end ');
    expect(fishScript).toContain(`        case launch
            __bell_skip_flags '--registry --bin' $words >/dev/null; and return 1
`);
    expect(fishScript.match(/; and return 1$/gmu)).toHaveLength(handingCommands.length);
    expect(fishScript).toContain('--condition __bell_takes_flags --long-option json');
  });

  describe.each(COMPLETION_SHELLS)('in a real %s', (shell) =>
  {
    it.skipIf(!isShellInstalled(shell)).each([
      { line: 'bell add -', offered: ['-g', '--global', '--allow-young', '--unsafe', '--bin', '--yes'], left: [] },
      { line: 'bell add -g --', offered: ['--allow-young', '--unsafe', '--bin', '--yes'], left: [] },
      { line: 'bell -g add --', offered: ['--allow-young', '--unsafe', '--bin', '--yes'], left: [] },
      { line: 'bell x --', offered: ['--allow-young', '--bin', '--target', '--yes'], left: ['--unsafe'] },
      { line: 'bell install -', offered: ['-g', '--global', '--frozen-lockfile', '--bin'], left: ['--unsafe'] },
      { line: 'bell i --global --', offered: ['--frozen-lockfile', '--bin', '--yes'], left: ['--unsafe'] },
      { line: 'bell ls -', offered: ['-g', '--global', '--json'], left: ['--bin', '--yes'] },
      { line: 'bell build -', offered: ['--release', '--json'], left: ['-g', '--global'] },
    ])('offers $offered and not $left for $line', (testCase) =>
    {
      const offered = completersByShell[shell](testCase.line);

      expect(offered).toEqual(expect.arrayContaining(testCase.offered));
      expect(offered.filter((word) => testCase.left.includes(word))).toEqual([]);
    });
  });

  it('offers a command under the first word of each of its names once, and no form with the flag', () =>
  {
    const script = formatBashScriptOf(commands);

    expect(completeInBash(script, ['bell', 'add'])).toEqual(['add']);
    expect(completeInBash(script, ['bell', 'ins'])).toEqual(['install']);
    expect(completeInBash(script, ['bell', 'ls'])).toEqual(['ls']);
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
