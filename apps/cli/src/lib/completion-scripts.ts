import type { CommandOptions, CompletionList, CompletionShell } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';

import { COMPLETION_SHELLS, machineFormOptions } from '@rattlebell/contract/commands';

import { isShortAlias, listCommandAliases, listCommandNames } from '../command.ts';
import { bellProgramNames } from './program-name.ts';
import { quotePosixShellText } from './shell-arguments.ts';

// A name of the command table stands unquoted in the scripts: in a case pattern of bash, an option spec of zsh, and a
// condition of fish.
const plainWordPattern = /^[a-z][a-z0-9-]*$/;
// Choices include compiler targets, such as x86_64-linux.
const plainChoicePattern = /^[a-z0-9][a-z0-9_-]*$/;

type CompletionFlag = {
  // Without its leading dashes, such as registry or no-frozen-lockfile.
  name: string;
  // One letter, such as g; null for a flag without a short form.
  short: string | null;
  takesValue: boolean;
  valueName?: string;
  projectList?: CompletionList;
  choices?: string;
};

type CompletionArgument =
  | { kind: 'words'; words: string[]; }
  | { kind: CompletionList; repeat: boolean; };

type CompletionCommand = {
  name: string;
  // The name, then its short forms, such as install i: the scripts take each, and offer only the name.
  words: string[];
  summary: string;
  flags: CompletionFlag[];
  argument: CompletionArgument | null;
  // Whether the arguments of a program start right behind the first argument, where no flag of bell follows. Behind `--`
  // none follows for any command.
  endsFlagsAtFirstArgument: boolean;
};

type CompletionModel = {
  commands: CompletionCommand[];
  globalFlags: CompletionFlag[];
};

const validatePlainWord = (name: string): void =>
{
  if (!plainWordPattern.test(name))
  {
    throw new Error(`The name "${name}" of the command table cannot stand unquoted in a completion script.`);
  }
};

const buildCompletionFlags = (options: CommandOptions, command?: string): CompletionFlag[] =>
{
  return Object.entries(options).flatMap(([name, option]): CompletionFlag[] =>
  {
    validatePlainWord(name);

    if (option.type === 'string')
    {
      const flag: CompletionFlag = { name: name, short: null, takesValue: true, valueName: option.valueName };

      // Other commands with --bin, such as x, take the program of a published package.
      if (name === 'bin' && (command === 'build' || command === 'run' || command === 'test'))
      {
        flag.projectList = 'programs';
      }
      else if (command === 'test' && name === 'test')
      {
        flag.projectList = 'tests';
      }
      else if (option.valueName === 'package')
      {
        flag.projectList = 'packages';
      }

      if (option.choices !== undefined)
      {
        for (const choice of option.choices)
        {
          if (!plainChoicePattern.test(choice))
          {
            throw new Error(`The choice "${choice}" of --${name} cannot stand unquoted in a completion script.`);
          }
        }

        flag.choices = option.choices.join(' ');
      }

      return [flag];
    }

    // command-line.ts parses with allowNegative, and --no-<name> differs from leaving the flag out only where no default
    // stands in for it.
    if (option.default === null)
    {
      return [
        { name: name, short: null, takesValue: false },
        { name: `no-${name}`, short: null, takesValue: false },
      ];
    }

    return [{ name: name, short: option.short ?? null, takesValue: false }];
  });
};

// The first word of each name but a short form, once: add and install for add -g, which is also called install -g.
const listOfferedWords = (entry: CommandEntry): string[] =>
{
  const names = listCommandNames(entry).filter((name) => name === entry.name || !isShortAlias(name));

  return [...new Set(names.map((name) => name.split(' ')[0] ?? name))];
};

const findArgument = (firstWord: string, entries: CommandEntry[]): CompletionArgument | null =>
{
  const secondWords = new Set<string>();

  for (const name of entries.flatMap(listCommandNames))
  {
    const [first, second] = name.split(' ');

    if (first === firstWord && second !== undefined && second !== '-g')
    {
      validatePlainWord(second);
      secondWords.add(second);
    }
  }

  if (secondWords.size > 0)
  {
    return { kind: 'words', words: [...secondWords] };
  }

  switch (firstWord)
  {
    case 'completion':
      return { kind: 'words', words: [...COMPLETION_SHELLS] };
    case 'run':
      return { kind: 'run', repeat: false };
    case 'docs':
    case 'info':
      return { kind: 'packages', repeat: false };
    case 'tree':
    case 'why':
      return { kind: 'dependencies', repeat: false };
    case 'outdated':
    case 'remove':
    case 'update':
      return { kind: 'packages', repeat: true };
    default:
      return null;
  }
};

const buildCompletionModel = (params: {
  commands: CommandEntry[];
  globalOptions: CommandOptions;
}): CompletionModel =>
{
  // A command of two words, such as toolchain install or add -g, completes as its first word with the summary of the
  // first command of that word and the flags of all of them.
  const offers = params.commands.flatMap((entry) =>
  {
    return listOfferedWords(entry).map((word) => ({ word: word, entry: entry }));
  });
  const offersByWord = Map.groupBy(offers, (offer) => offer.word);
  const commands = [...offersByWord].map(([firstWord, wordOffers]) =>
  {
    const entries = wordOffers.map((offer) => offer.entry);
    const words = [firstWord, ...entries.flatMap(listCommandAliases).filter(isShortAlias)];

    for (const word of words)
    {
      validatePlainWord(word);
    }

    const flags = entries.flatMap((entry) => buildCompletionFlags(entry.description.options, firstWord));
    const uniqueFlags = [...new Map(flags.map((flag) => [flag.name, flag])).values()];

    return {
      name: firstWord,
      words: words,
      summary: entries[0]?.description.summary ?? '',
      flags: uniqueFlags,
      argument: findArgument(firstWord, entries),
      // The scripts take the word behind the first one for the first argument, which in a command of two words is none.
      endsFlagsAtFirstArgument: entries.some((entry) =>
      {
        return entry.name === firstWord && entry.description.programArgumentsStart !== undefined;
      }),
    };
  });

  return { commands: commands, globalFlags: buildCompletionFlags(params.globalOptions) };
};

// Each spelling of the flag, such as -g and --global.
const listFlagSpellings = (flag: CompletionFlag): string[] =>
{
  return flag.short === null ? [`--${flag.name}`] : [`-${flag.short}`, `--${flag.name}`];
};

const formatFlagWords = (flags: CompletionFlag[]): string =>
{
  return flags.flatMap(listFlagSpellings).join(' ');
};

const formatValueFlagWords = (flags: CompletionFlag[]): string =>
{
  return formatFlagWords(flags.filter((flag) => flag.takesValue));
};

// Inside single quotes fish reads \' and \\ as escapes.
const quoteFishText = (text: string): string =>
{
  return `'${text.replaceAll('\\', '\\\\').replaceAll(`'`, `\\'`)}'`;
};

const needsCommandCase = (command: CompletionCommand): boolean =>
{
  return command.flags.length > 0 || command.endsFlagsAtFirstArgument || command.argument !== null;
};

const buildBashChoiceLines = (flags: CompletionFlag[], indent: string): string[] =>
{
  return flags.flatMap((flag) =>
    flag.projectList !== undefined
      ? [`${indent}if [[ "$value_flag" == --${flag.name} ]]; then value_list=${flag.projectList}; fi`]
      : flag.choices === undefined
      ? []
      : [`${indent}if [[ "$value_flag" == --${flag.name} ]]; then value_choices="${flag.choices}"; fi`]
  );
};

const formatBashCommandCase = (command: CompletionCommand): string =>
{
  const lines = [
    `        ${command.words.join('|')})`,
    `          flags="$flags ${formatFlagWords(command.flags)}"`,
  ];
  const valueFlagWords = formatValueFlagWords(command.flags);

  if (valueFlagWords !== '')
  {
    lines.push(`          value_flags="$value_flags ${valueFlagWords}"`);
  }

  lines.push(...buildBashChoiceLines(command.flags, '          '));

  if (command.endsFlagsAtFirstArgument)
  {
    lines.push('          ends_flags_at_first_argument=1');
  }

  if (command.argument?.kind === 'words')
  {
    lines.push(`          choices="${command.argument.words.join(' ')}"`);
  }
  else if (command.argument !== null)
  {
    lines.push(`          list=${command.argument.kind}`, `          repeat=${command.argument.repeat ? '1' : '0'}`);
  }

  lines.push('          ;;');

  return lines.join('\n');
};

const formatBashScript = (model: CompletionModel): string =>
{
  const commandCases = model.commands
    .filter(needsCommandCase)
    .map(formatBashCommandCase)
    .join('\n');
  const commandNames = model.commands.map((command) => command.name).join(' ');
  const paths = model.commands.flatMap((command) => command.flags).filter((flag) =>
    flag.projectList === undefined && (flag.valueName === 'folder' || flag.valueName === 'file')
  );
  const pathCases = [...new Map(paths.map((flag) => [flag.name, flag])).values()].map((flag) =>
  {
    return `      --${flag.name}) path_type=${flag.valueName === 'folder' ? '-d' : '-f'} ;;`;
  }).join('\n');

  return `# The completion of bell for bash. Load it with: eval "$(bell completion bash)"
_bell_completion()
{
  local current="\${COMP_WORDS[COMP_CWORD]}"
  # The words before the current one. COMP_WORDS also breaks at each = : and @, inside a URL or a package name.
  local line="\${COMP_LINE:0:COMP_POINT}"
  local current_part="\${line##*[[:space:]]}"
  local -a words
  read -ra words <<< "\${line:0:\${#line}-\${#current_part}}"
  local previous="\${words[\${#words[@]}-1]}"
  local value_choices="" value_list="" value_flag="$previous" value_prefix="$current"
  if [[ "$current_part" == --*=* ]]; then
    value_flag="\${current_part%%=*}"
    value_prefix="\${current_part#*=}"
  fi
  local command=""
  # The global options, which alone stand before the command. The command adds its own for the words behind it.
  local flags="${formatFlagWords(model.globalFlags)}"
  local value_flags="${formatValueFlagWords(model.globalFlags)}"
${buildBashChoiceLines(model.globalFlags, '  ').join('\n')}
  local ends_flags_at_first_argument=0
  local choices="" list="" repeat=0 positionals=0 machine=0 program_selected=0 skip_programs=0
  local candidate prefix path_type=""
  local index
  COMPREPLY=()
  for ((index = 1; index < \${#words[@]}; index++)); do
    case "\${words[index]}" in
      -g|--global) machine=1 ;;
      --bin|--bin=*) program_selected=1 ;;
      --package|--package=*) skip_programs=1; program_selected=1 ;;
      --list) if [[ "$command" == run ]]; then skip_programs=1; program_selected=1; fi ;;
      --release|--compiler|--compiler=*|--target|--target=*)
        if [[ "$list" == run ]]; then list=run-programs; fi ;;
    esac
    if [[ " $value_flags " == *" \${words[index]} "* ]]; then
      index=$((index + 1))
    elif [[ -n "$command" && "\${words[index]}" == -- ]]; then
      return 0
    elif [[ "\${words[index]}" != -* && $ends_flags_at_first_argument == 1 ]]; then
      return 0
    elif [[ "\${words[index]}" != -* && -z "$command" ]]; then
      command="\${words[index]}"
      case "$command" in
${commandCases}
      esac
    elif [[ "\${words[index]}" != -* ]]; then
      positionals=$((positionals + 1))
    fi
  done

  if [[ -n "$value_choices" ]]; then
    COMPREPLY=($(compgen -W "$value_choices" -- "$value_prefix"))
    return 0
  fi

  if [[ -n "$value_list" ]]; then
    if [[ "$value_list" == programs && $skip_programs == 1 ]]; then return 0; fi
    list="$value_list"
    program_selected=0
    repeat=1
    if [[ "$current_part" == --*=* ]]; then current_part="$value_prefix"; fi
  elif [[ " $value_flags " == *" $previous "* ]]; then
    case "$previous" in
${pathCases}
      *) return 0 ;;
    esac
    if [[ -n "$path_type" ]]; then
      compopt -o filenames 2>/dev/null || :
      while IFS= read -r candidate; do
        COMPREPLY+=("$candidate")
      done < <(compgen "$path_type" -- "$current")
      return 0
    fi
  fi

  if [[ -z "$command" && "$current" != -* ]]; then
    COMPREPLY=($(compgen -W "${commandNames}" -- "$current"))
    return 0
  fi

  if [[ "$current_part" != -* && ( $positionals == 0 || $repeat == 1 ) ]]; then
    if [[ -n "$choices" ]]; then
      COMPREPLY=($(compgen -W "$choices" -- "$current"))
      return 0
    elif [[ -n "$list" && $machine == 0 && $program_selected == 0 ]]; then
      # Return only the part after a word break that bash has left in the line, as in test:all.
      prefix="\${current_part%"$current"}"
      if [[ "$current" == : || "$current" == @ ]]; then prefix="$current_part"; fi
      while IFS= read -r candidate; do
        if [[ "$candidate" == "$current_part"* ]]; then COMPREPLY+=("\${candidate#"$prefix"}"); fi
      done < <(command "\${COMP_WORDS[0]}" completion --list "$list" 2>/dev/null)
      return 0
    fi
  fi

  COMPREPLY=($(compgen -W "$flags" -- "$current"))
}

complete -F _bell_completion ${bellProgramNames.join(' ')}`;
};

const listZshFlagSpecs = (flag: CompletionFlag): string[] =>
{
  if (flag.takesValue)
  {
    const action = flag.projectList !== undefined
      ? `_bell_project_names ${flag.projectList}`
      : flag.valueName === 'folder'
      ? '_files -/'
      : flag.valueName === 'file'
      ? '_files'
      : flag.choices !== undefined
      ? `(${flag.choices})`
      : ' ';

    return [`'--${flag.name}=:${flag.name}:${action}'`];
  }

  const spellings = listFlagSpellings(flag);
  // The list in front keeps zsh from offering one spelling behind another.
  const exclusion = spellings.length === 1 ? '' : `(${spellings.join(' ')})`;

  return spellings.map((spelling) => `'${exclusion}${spelling}'`);
};

const formatZshFlagLines = (flags: CompletionFlag[], indent: string): string =>
{
  return flags.flatMap(listZshFlagSpecs).map((spec) => `${indent}${spec}`).join('\n');
};

const formatZshCommandCase = (command: CompletionCommand): string =>
{
  const flagsEnd = command.endsFlagsAtFirstArgument ? `\n          flags_end=(-A '-*')` : '';
  const argument = command.argument;
  const argumentsLine = argument === null
    ? ''
    : argument.kind === 'words'
    ? `\n          arguments=('1: :(${argument.words.join(' ')})' '*: :')`
    : argument.repeat
    ? `\n          arguments=('*: :_bell_project_names ${argument.kind}')`
    : `\n          arguments=('1: :_bell_project_names ${argument.kind}' '*: :')`;

  return `        ${command.words.join('|')})
          command_flags=(
${formatZshFlagLines(command.flags, '            ')}
          )${flagsEnd}${argumentsLine}
          ;;`;
};

const formatZshScript = (model: CompletionModel): string =>
{
  const commandLines = model.commands
    .map((command) => `    ${quotePosixShellText(`${command.name}:${command.summary}`)}`)
    .join('\n');
  const commandCases = model.commands
    .filter(needsCommandCase)
    .map(formatZshCommandCase)
    .join('\n');
  const hiddenFlagSpecs = buildCompletionFlags(machineFormOptions)
    .flatMap(listFlagSpellings)
    .map((spelling) => `'!${spelling}'`)
    .join(' ');

  return `#compdef ${bellProgramNames.join(' ')}

# The completion of bell for zsh. Load it with: eval "$(bell completion zsh)"
_bell_project_names()
{
  # _arguments puts compadd options before the kind of name.
  local kind="$argv[-1]"
  argv[-1]=()
  if (( \${before[(Ie)-g]} || \${before[(Ie)--global]} )); then return 1; fi
  if [[ "$kind" == run ]]; then
    if [[ -n "$opt_args[--package]" || -n "$opt_args[--bin]" ]] || (( \${before[(Ie)--list]} )); then return 1; fi
    if [[ -n "$opt_args[--target]" || -n "$opt_args[--compiler]" ]] || (( \${before[(Ie)--release]} )); then kind=run-programs; fi
  fi
  if [[ "$kind" == programs && "$words[1]" == run ]] && (( \${before[(Ie)--list]} )); then return 1; fi
  if [[ "$kind" == programs && -n "$opt_args[--package]" ]]; then return 1; fi
  local -a names
  names=("\${(@f)$(command "$program" completion --list "$kind" 2>/dev/null)}")
  compadd "$@" -a names
}

_bell()
{
  local curcontext="$curcontext" state state_descr line
  typeset -A opt_args
  local -a global_flags commands command_flags flags_end
  local program="$words[1]"
  local -a before=("\${(@)words[1,CURRENT-1]}") arguments=('*: :')
  if (( \${before[(Ie)--]} )); then return 1; fi

  global_flags=(
${formatZshFlagLines(model.globalFlags, '    ')}
  )
  commands=(
${commandLines}
  )

  # A spec behind ! is read in front of the command, not offered there.
  _arguments -C -A '-*' $global_flags ${hiddenFlagSpecs} ': :->command' '*:: :->arguments'

  case $state in
    command)
      _describe -t commands 'bell command' commands
      ;;
    arguments)
      case $words[1] in
${commandCases}
      esac
      _arguments -S $flags_end $global_flags $command_flags $arguments
      ;;
  esac
}

if [[ $funcstack[1] == _bell ]]; then
  _bell "$@"
else
  compdef _bell ${bellProgramNames.join(' ')}
fi`;
};

const formatFishFlagLine = (flag: CompletionFlag, condition: string): string =>
{
  const shortOption = flag.short === null ? '' : ` --short-option ${flag.short}`;
  const valueOption = !flag.takesValue
    ? ''
    : flag.projectList !== undefined
    ? ` --exclusive --arguments '(__bell_project_names ${flag.projectList})'`
    : flag.valueName === 'file'
    ? ' --require-parameter --force-files'
    : flag.valueName === 'folder'
    ? " --exclusive --arguments '(__fish_complete_directories)'"
    : flag.choices !== undefined
    ? ` --exclusive --arguments '${flag.choices}'`
    : ' --exclusive';

  return `    complete --command $program${condition}${shortOption} --long-option ${flag.name}${valueOption}`;
};

const formatFishFlagsEndCase = (command: CompletionCommand, globalFlags: CompletionFlag[]): string =>
{
  const valueFlagWords = formatValueFlagWords([...globalFlags, ...command.flags]);

  return `        case ${command.words.join(' ')}
            __bell_skip_flags '${valueFlagWords}' $words >/dev/null; and return 1
`;
};

// The script reads the command word itself, because __fish_seen_subcommand_from matches any later word too, such as
// the argument i of bell search i.
const formatFishScript = (model: CompletionModel): string =>
{
  const globalFlagLines = model.globalFlags.map((flag) => formatFishFlagLine(flag, ' --condition __bell_takes_flags'));
  const commandLines = model.commands.map((command) =>
  {
    const description = quoteFishText(command.summary);

    return `    complete --command $program --condition __bell_needs_command --arguments ${command.name} --description ${description}`;
  });
  const commandFlagLines = model.commands.flatMap((command) =>
  {
    const condition = ` --condition '__bell_command_is ${command.words.join(' ')}'`;

    return command.flags.map((flag) =>
    {
      return formatFishFlagLine(flag, condition);
    });
  });
  const argumentLines = model.commands.flatMap((command) =>
  {
    const argument = command.argument;

    if (argument === null)
    {
      return [];
    }

    const values = formatValueFlagWords([...model.globalFlags, ...command.flags]);
    const repeat = argument.kind !== 'words' && argument.repeat;
    const first = repeat ? '' : `; and __bell_first_argument "${values}"`;
    const condition = `__bell_command_is ${command.words.join(' ')}${first}`;
    const choices = argument.kind === 'words'
      ? argument.words.join(' ')
      : `(__bell_project_names ${argument.kind})`;

    return [`    complete --command $program --condition '${condition}' --arguments '${choices}'`];
  });
  const lines = [...globalFlagLines, ...commandLines, ...commandFlagLines, ...argumentLines].join('\n');
  const flagsEndCases = model.commands
    .filter((command) => command.endsFlagsAtFirstArgument)
    .map((command) => formatFishFlagsEndCase(command, model.globalFlags))
    .join('');

  return `# The completion of bell for fish. Load it with: bell completion fish | source
# Prints the words behind $argv[1], from the first one on that is no option and no value of an option. $argv[1] names the
# options that take a value, with a space between them. Returns 1 where there is no such word.
function __bell_skip_flags
    set -l value_flags (string split --no-empty ' ' -- $argv[1])
    set -e argv[1]
    while set -q argv[1]
        if contains -- $argv[1] $value_flags
            set -e argv[1]
        else if not string match --quiet -- '-*' $argv[1]
            printf '%s\\n' $argv
            return 0
        end
        set -e argv[1]
    end
    return 1
end

# The words from the command of the line on. Only a global option stands before the command.
function __bell_command_words
    set -l words (commandline -opc)
    set -e words[1]
    __bell_skip_flags '${formatValueFlagWords(model.globalFlags)}' $words
end

function __bell_needs_command
    not __bell_command_words >/dev/null
end

# Whether an option of bell may follow. Behind -- fish itself offers none.
function __bell_takes_flags
    set -l words (__bell_command_words); or return 0
    set -l command_word $words[1]
    set -e words[1]
    switch $command_word
${flagsEndCases}    end
    return 0
end

function __bell_command_is
    __bell_takes_flags; or return 1
    set -l words (__bell_command_words); or return 1
    contains -- $words[1] $argv
end

function __bell_first_argument
    set -l words (__bell_command_words); or return 1
    set -e words[1]
    if contains -- -- $words
        return 1
    end
    not __bell_skip_flags "$argv[1]" $words >/dev/null
end

function __bell_project_names
    set -l words (commandline -opc)
    if contains -- -- $words; or contains -- -g $words; or contains -- --global $words
        return 1
    end
    if string match -q -- '-*' (commandline -ct); and not string match -qr -- '^--(bin|test|package)=' (commandline -ct)
        return 1
    end
    if test "$argv[1]" = programs
        if string match -qr -- '^--package(=|$)' $words
            return 1
        end
        if contains -- --list $words; and __bell_command_is run
            return 1
        end
    else if test "$argv[1]" = run
        if string match -qr -- '^--(bin|package)(=|$)|^--list$' $words
            return 1
        end
        if string match -qr -- '^--(target|compiler)(=|$)|^--release$' $words
            set argv[1] run-programs
        end
    end
    command "$words[1]" completion --list "$argv[1]" 2>/dev/null
end

for program in ${bellProgramNames.join(' ')}
    complete --command $program --no-files
${lines}
end`;
};

const completionScriptFormatters: Record<CompletionShell, (model: CompletionModel) => string> = {
  bash: formatBashScript,
  zsh: formatZshScript,
  fish: formatFishScript,
};

// The script completes the commands of the table and the options of each, under every name of the program.
export const formatCompletionScript = (params: {
  shell: CompletionShell;
  commands: CommandEntry[];
  globalOptions: CommandOptions;
}): string =>
{
  const model = buildCompletionModel({ commands: params.commands, globalOptions: params.globalOptions });

  return completionScriptFormatters[params.shell](model);
};
