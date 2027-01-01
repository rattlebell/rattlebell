import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { aroundAll, describe, expect, it, vi } from 'vitest';

import type { CommandOptions } from '@rattlebell/contract/commands';

import { createSpecProgram, skipWithoutPosixShell } from '@rattlebell/child-process/program.fixtures';
import { commandCatalogue, COMPLETION_SHELLS, globalCommandOptions } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';

import { buildIdleCommandEntry, launchDescription } from '../testing/idle-command.ts';
import { formatCompletionScript } from './completion-scripts.ts';

const commands = Object.entries(commandCatalogue).map(([name, description]) =>
{
  return buildIdleCommandEntry(name, description);
});

const buildSpecCommandEntry = (params: {
  name: string;
  summary: string;
  options: CommandOptions;
}): CommandEntry =>
{
  return buildIdleCommandEntry(params.name, {
    group: 'project',
    alias: null,
    summary: params.summary,
    usage: `bell ${params.name}`,
    options: params.options,
    allowPositionals: true,
    guide: { title: 'Frobnicating', slug: 'frobnicating' },
    note: null,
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

const tableWithLaunch = [...commands, buildIdleCommandEntry('launch', { ...launchDescription, alias: null })];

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
  zshDump?: string;
  driver: string;
  line: string;
}): string =>
{
  const run = spawnSync(params.shell, [...params.shellArguments, '-c', params.driver], {
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'] ?? '',
      TERM: 'xterm',
      BEL_COMPLETION_PATH: process.env['PATH'] ?? '',
      BEL_COMPLETION_DUMP: params.zshDump ?? '',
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
const completeInZsh = (line: string, dump: string): string[] =>
{
  const output = runShellDriver({
    shell: 'zsh',
    shellArguments: ['-f'],
    zshDump: dump,
    driver: `zmodload zsh/zpty
zpty bell zsh -f -i
zpty -w bell 'export PATH="$BEL_COMPLETION_PATH"; autoload -Uz compinit; compinit -u -d "$BEL_COMPLETION_DUMP"; eval "$BEL_COMPLETION_SCRIPT"; LISTMAX=1000; bindkey "^I" list-choices; PROMPT=REA""DY'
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
      '--plain',
      '--no-plain',
      '--verbose',
      '--registry',
      '--offline',
      '--no-offline',
      '--help',
      '--version',
      '--force',
      '--strict',
      '--no-strict',
      '--level',
    ]);
    expect(completeInBash(script, ['bell', 'frobnicate', '--level', ''])).toEqual([]);
  });

  it('offers the choices of a new option after a blank or an equal sign in bash', () =>
  {
    const example = buildSpecCommandEntry({
      name: 'review',
      summary: 'Review changes.',
      options: {
        level: {
          type: 'string',
          default: null,
          valueName: 'level',
          description: 'Choose a level.',
          choices: ['whole', 'changed', 'checked_files'],
        },
      },
    });
    const script = formatBashScriptOf([example, frobnicateCommand]);

    expect(completeInBash(script, ['bell', 'review', '--level', 'ch'])).toEqual(['changed', 'checked_files']);
    expect(completeInBash(script, ['bell', 'review', '--level=ch'])).toEqual(['changed', 'checked_files']);
    expect(completeInBash(script, ['bell', 'review', '--level='])).toEqual(['whole', 'changed', 'checked_files']);
    expect(completeInBash(script, ['bell', 'frobnicate', '--level', ''])).toEqual([]);
    expect(completeInBash(script, ['bell', 'review', '--', '--level', ''])).toEqual([]);
  });

  it.each(COMPLETION_SHELLS)('refuses a choice made up of two words in %s', (shell) =>
  {
    const example = buildSpecCommandEntry({
      name: 'review',
      summary: 'Review changes.',
      options: {
        level: { type: 'string', default: null, valueName: 'level', description: 'Level.', choices: ['two words'] },
      },
    });

    expect(() => formatCompletionScript({ shell: shell, commands: [example], globalOptions: {} }))
      .toThrow('"two words"');
  });

  it('offers global choices before or after a command in bash', () =>
  {
    const script = formatCompletionScript({
      shell: 'bash',
      commands: commands,
      globalOptions: {
        style: { type: 'string', default: null, valueName: 'style', description: 'Style.', choices: ['short', 'long'] },
      },
    });

    expect(completeInBash(script, ['bell', '--style', ''])).toEqual(['short', 'long']);
    expect(completeInBash(script, ['bell', 'docs', '--style=l'])).toEqual(['long']);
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

  it('takes nested words from the catalogue and checks them before putting them in a script', () =>
  {
    const subcommand = (name: string): CommandEntry =>
      buildSpecCommandEntry({ name: name, summary: 'A new command.', options: {} });
    const script = formatBashScriptOf([...commands, subcommand('project open'), subcommand('project close')]);

    expect(completeInBash(script, ['bell', 'project', ''])).toEqual(['open', 'close']);
    expect(completeInBash(script, ['bell', 'project', 'op'])).toEqual(['open']);
    expect(() => formatBashScriptOf([subcommand('project Capital')])).toThrow('Capital');
  });

  it('completes the negative form of a boolean option only where no default stands in for it', () =>
  {
    const script = formatBashScriptOf(commands);

    expect(completeInBash(script, ['bell', 'install', '--no'])).toEqual([
      '--no-plain',
      '--no-offline',
      '--no-frozen-lockfile',
    ]);
    expect(completeInBash(script, ['bell', 'build', '--no'])).toEqual(['--no-plain', '--no-offline']);
    expect(completeInBash(script, ['bell', 'install', '--pl'])).toEqual(['--plain']);
  });

  it('completes the options of install after its alias i in bash, and offers the alias as no command', () =>
  {
    const script = formatBashScriptOf(commands);

    expect(completeInBash(script, ['bell', 'i', '--no'])).toEqual([
      '--no-plain',
      '--no-offline',
      '--no-frozen-lockfile',
    ]);
    expect(completeInBash(script, ['bell', '--json', 'i', '--fro'])).toEqual(['--frozen-lockfile', '--from']);
    expect(completeInBash(script, ['bell', 'i', '-g', '--from', 'package.j'])).toContain('package.json');
    expect(completeInBash(script, ['bell', 'build', '--compiler', 'package.j'])).toEqual([]);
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
    const installed = isShellInstalled(shell);
    let zshDump = '';

    // Each case gets a fresh shell. Build just the index of installed completions once, before loading bell
    // and apart from the user's index. Each interactive shell still lets compinit check that index.
    if (shell === 'zsh' && installed)
    {
      aroundAll(async (runSuite) =>
      {
        const folder = await mkdtemp(join(tmpdir(), 'rattlebell-zsh-'));

        try
        {
          zshDump = join(folder, 'zcompdump');
          runShellDriver({
            shell: 'zsh',
            shellArguments: ['-f'],
            zshDump: zshDump,
            driver: 'autoload -Uz compinit && compinit -u -d "$BEL_COMPLETION_DUMP" && [[ -s "$BEL_COMPLETION_DUMP" ]]',
            line: '',
          });
          await runSuite();
        }
        finally
        {
          await rm(folder, { recursive: true, force: true });
        }
      });
    }

    it.skipIf(!installed).each([
      { line: 'bell run ', offered: ['test:all', 'verify', 'serve', 'worker'], left: ['json'] },
      { line: 'bell run --release ', offered: ['serve'], left: ['test:all', 'verify', 'worker'] },
      { line: 'bell run --target x86_64-linux ', offered: ['serve'], left: ['verify', 'worker'] },
      { line: 'bell run --compiler=/tools ', offered: ['serve'], left: ['verify', 'worker'] },
      { line: 'bell run --list ', offered: [], left: ['serve', 'worker', 'verify'] },
      { line: 'bell run --list --package ', offered: ['json'], left: ['serve', 'verify'] },
      { line: 'bell run --list --bin ', offered: [], left: ['serve', 'worker', 'verify'] },
      { line: 'bell test --list --bin ', offered: ['serve', 'worker'], left: ['verify'] },
      { line: 'bell run --package ', offered: ['@acme/file_path', 'json'], left: ['verify'] },
      { line: 'bell run --bin ', offered: ['serve', 'worker'], left: ['verify', 'volume'] },
      {
        line: 'bell run --bin=se',
        offered: shell === 'fish' ? ['--bin=serve', '--bin=serve_dev'] : ['serve', 'serve_dev'],
        left: ['--bin=worker', 'worker', 'verify'],
      },
      { line: 'bell run --package json --bin ', offered: [], left: ['serve', 'worker', 'verify'] },
      { line: 'bell run --package=json --bin ', offered: [], left: ['serve', 'worker', 'verify'] },
      { line: 'bell run verify --bin ', offered: [], left: ['serve', 'worker'] },
      { line: 'bell x --bin ', offered: [], left: ['serve', 'worker'] },
      { line: 'bell build --bin ', offered: ['serve', 'worker'], left: ['verify', 'volume'] },
      {
        line: 'bell build --release --bin=se',
        offered: shell === 'fish' ? ['--bin=serve', '--bin=serve_dev'] : ['serve', 'serve_dev'],
        left: ['--bin=worker', 'worker', 'verify'],
      },
      { line: 'bell test --no-', offered: ['--no-doc'], left: ['--no-lib', '--no-ignored'] },
      { line: 'bell test --bin ', offered: ['serve', 'worker'], left: ['verify', 'volume'] },
      { line: 'bell test --test ', offered: ['volume', 'Extra-Case'], left: ['serve', 'volume.rt'] },
      {
        line: 'bell test --test=vol',
        offered: shell === 'fish' ? ['--test=volume', '--test=voltage'] : ['volume', 'voltage'],
        left: ['--test=Extra-Case', 'Extra-Case', 'volume.rt'],
      },
      { line: 'bell test -- --test ', offered: [], left: ['volume', 'Extra-Case'] },
      { line: 'bell run --bin serve ', offered: [], left: ['verify', 'worker'] },
      { line: 'bell run --package json ', offered: [], left: ['verify', 'serve'] },
      { line: 'bell run -- ', offered: [], left: ['verify', 'serve'] },
      { line: 'bell run verify ', offered: [], left: ['verify', 'serve', '--release'] },
      { line: 'bell remove ', offered: ['@acme/file_path', 'json'], left: ['verify', 'itoa'] },
      { line: 'bell tree ', offered: ['json', '@acme/text', 'itoa'], left: ['verify'] },
      { line: 'bell tree --depth 2 ', offered: ['json', 'itoa'], left: ['verify'] },
      { line: 'bell tree --invert ', offered: ['json', '@acme/text', 'itoa'], left: ['verify'] },
      { line: 'bell why --shortest ', offered: ['@acme/text', 'itoa'], left: ['verify'] },
      { line: 'bell tree json ', offered: [], left: ['json', 'itoa'] },
      { line: 'bell update json ', offered: ['@acme/file_path'], left: ['verify'] },
      { line: 'bell update -g ', offered: [], left: ['json', '@acme/file_path'] },
      { line: 'bell -g remove ', offered: [], left: ['json', '@acme/file_path'] },
      { line: 'bell info json ', offered: [], left: ['json', '@acme/file_path'] },
    ])('reads the project candidates for $line', async ({ line, offered, left }) =>
    {
      const bin = await createSpecProgram(
        'bell',
        `case "$*" in
  'completion --list scripts') printf '%s\\n' test:all verify ;;
  'completion --list run') printf '%s\\n' serve serve_dev test:all verify worker ;;
  'completion --list run-programs') printf '%s\\n' serve serve_dev ;;
  'completion --list packages') printf '%s\\n' @acme/file_path json ;;
  'completion --list dependencies') printf '%s\\n' @acme/file_path @acme/text itoa json ;;
  'completion --list programs') printf '%s\\n' serve serve_dev worker ;;
  'completion --list tests') printf '%s\\n' volume voltage Extra-Case ;;
  *) exit 1 ;;
esac`,
      );

      vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);

      try
      {
        const words = completersByShell[shell](line, zshDump);

        expect(words).toEqual(expect.arrayContaining(offered));
        expect(words.filter((word) => left.includes(word))).toEqual([]);
      }
      finally
      {
        vi.unstubAllEnvs();
      }
    });

    it.skipIf(!installed).each([
      { line: 'bell toolchain ', offered: ['install', 'ls', 'remove'], left: ['prune'] },
      {
        line: 'b --registry https://r.test advisory ',
        offered: ['file', 'change', 'withdraw', 'ls', 'info'],
        left: ['install'],
      },
      { line: 'rattlebell completion ', offered: ['bash', 'zsh', 'fish'], left: ['ls'] },
      { line: 'bell toolchain ls ', offered: [], left: ['install', 'ls'] },
      { line: 'bell toolchain -- ', offered: [], left: ['install', 'ls'] },
      {
        line: 'bell completion --list ',
        offered: ['scripts', 'packages', 'dependencies', 'programs', 'tests', 'run', 'run-programs'],
        left: ['bash'],
      },
      {
        line: 'bell search --sort ',
        offered: ['likes', 'newest', 'score', 'weekly-downloads'],
        left: ['bells', 'stars', '--all'],
      },
      { line: 'bell search --keyword web --sort s', offered: ['score'], left: ['stars', 'newest'] },
      { line: 'bell mutate --kind c', offered: ['comparison', 'constant', 'condition'], left: ['result'] },
      { line: 'bell functions --within ', offered: ['function', 'clause'], left: ['--all'] },
      { line: 'bell build --target ', offered: ['x86_64-linux', 'aarch64-darwin'], left: ['--release'] },
      { line: 'bell toolchain install --target ', offered: ['x86_64-linux', 'aarch64-darwin'], left: ['ls'] },
      { line: 'bell docs --contract-coverage --sa', offered: ['--sarif'], left: ['--format'] },
      { line: 'bell docs --format ', offered: ['markdown', 'html'], left: ['--overwrite'] },
      { line: 'bell audit --severity ', offered: ['low', 'medium', 'high', 'critical'], left: ['--fix'] },
      { line: 'bell add -', offered: ['-g', '--global', '--allow-young', '--unsafe', '--bin', '--yes'], left: [] },
      {
        line: 'bell add -g --',
        offered: ['--allow-young', '--unsafe', '--bin', '--yes', '--from', '--compiler'],
        left: [],
      },
      { line: 'bell update -g --', offered: ['--compiler', '--dry-run', '--yes'], left: [] },
      { line: 'bell outdated -g --', offered: ['--compiler'], left: [] },
      { line: 'bell -g add --', offered: ['--allow-young', '--unsafe', '--bin', '--yes'], left: [] },
      { line: 'bell test --', offered: ['--shard', '--jobs', '--list', '--fail-fast'], left: [] },
      { line: 'bell x --', offered: ['--allow-young', '--bin', '--target', '--compiler', '--yes'], left: ['--unsafe'] },
      { line: 'bell install -', offered: ['-g', '--global', '--frozen-lockfile', '--bin'], left: ['--unsafe'] },
      { line: 'bell i --global --', offered: ['--frozen-lockfile', '--bin', '--yes', '--from'], left: ['--unsafe'] },
      { line: 'bell ls -', offered: ['-g', '--global', '--json', '--export'], left: ['--bin', '--yes'] },
      { line: 'bell build -', offered: ['--release', '--json'], left: ['-g', '--global'] },
    ])('offers $offered and not $left for $line', (testCase) =>
    {
      const offered = completersByShell[shell](testCase.line, zshDump);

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
