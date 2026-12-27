import type { CommandOptions, CompletionShell } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';

import { listCommandAliases } from '../command.ts';
import { quotePosixShellText } from './shell-arguments.ts';

// The package installs the program under all three names.
const programNames = ['bell', 'b', 'rattlebell'];

// A name of the command table stands unquoted in the scripts: in a case pattern of bash, an option spec of zsh, and a
// condition of fish.
const plainWordPattern = /^[a-z][a-z0-9-]*$/;

type CompletionFlag = {
  // Without its leading dashes, such as registry or no-frozen-lockfile.
  name: string;
  takesValue: boolean;
};

type CompletionCommand = {
  name: string;
  // The name, then the aliases, such as install i: the scripts take each, and offer only the name.
  words: string[];
  summary: string;
  flags: CompletionFlag[];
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

const buildCompletionFlags = (options: CommandOptions): CompletionFlag[] =>
{
  return Object.entries(options).flatMap(([name, option]): CompletionFlag[] =>
  {
    validatePlainWord(name);

    if (option.type === 'string')
    {
      return [{ name: name, takesValue: true }];
    }

    // command-line.ts parses with allowNegative, and --no-<name> differs from leaving the flag out only where no default
    // stands in for it.
    if (option.default === null)
    {
      return [{ name: name, takesValue: false }, { name: `no-${name}`, takesValue: false }];
    }

    return [{ name: name, takesValue: false }];
  });
};

const buildCompletionModel = (params: {
  commands: CommandEntry[];
  globalOptions: CommandOptions;
}): CompletionModel =>
{
  // A command of two words, such as toolchain install, completes as its first word with the summary of the first
  // command of that word and the flags of all of them.
  const commandsByFirstWord = Map.groupBy(params.commands, (entry) => entry.name.split(' ')[0] ?? entry.name);
  const commands = [...commandsByFirstWord].map(([firstWord, entries]) =>
  {
    const words = [firstWord, ...entries.flatMap(listCommandAliases)];

    for (const word of words)
    {
      validatePlainWord(word);
    }

    const flags = entries.flatMap((entry) => buildCompletionFlags(entry.description.options));
    const uniqueFlags = [...new Map(flags.map((flag) => [flag.name, flag])).values()];

    return {
      name: firstWord,
      words: words,
      summary: entries[0]?.description.summary ?? '',
      flags: uniqueFlags,
      endsFlagsAtFirstArgument: entries.some((entry) =>
      {
        return entry.name === firstWord && entry.description.programArgumentsStart === 'first-argument';
      }),
    };
  });

  return { commands: commands, globalFlags: buildCompletionFlags(params.globalOptions) };
};

const formatFlagWords = (flags: CompletionFlag[]): string =>
{
  return flags.map((flag) => `--${flag.name}`).join(' ');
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

const formatBashCommandCase = (command: CompletionCommand): string =>
{
  const lines = [
    `    ${command.words.join('|')})`,
    `      flags="$flags ${formatFlagWords(command.flags)}"`,
  ];
  const valueFlagWords = formatValueFlagWords(command.flags);

  if (valueFlagWords !== '')
  {
    lines.push(`      value_flags="$value_flags ${valueFlagWords}"`);
  }

  if (command.endsFlagsAtFirstArgument)
  {
    lines.push('      ends_flags_at_first_argument=1');
  }

  lines.push('      ;;');

  return lines.join('\n');
};

// The words before the command are global options alone, so only a global option skips the word of its value there.
const formatBashGlobalValueSkip = (globalFlags: CompletionFlag[]): string =>
{
  const valueFlags = globalFlags.filter((flag) => flag.takesValue);

  if (valueFlags.length === 0)
  {
    return '';
  }

  const pattern = valueFlags.map((flag) => `--${flag.name}`).join('|');

  return `      ${pattern}) index=$((index + 1)) ;;\n`;
};

const formatBashScript = (model: CompletionModel): string =>
{
  const commandCases = model.commands
    .filter((command) => command.flags.length > 0 || command.endsFlagsAtFirstArgument)
    .map(formatBashCommandCase)
    .join('\n');
  const commandNames = model.commands.map((command) => command.name).join(' ');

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
  local command=""
  local index
  for ((index = 1; index < \${#words[@]}; index++)); do
    case "\${words[index]}" in
${formatBashGlobalValueSkip(model.globalFlags)}      -*) ;;
      *)
        command="\${words[index]}"
        break
        ;;
    esac
  done

  local flags="${formatFlagWords(model.globalFlags)}"
  local value_flags="${formatValueFlagWords(model.globalFlags)}"
  local ends_flags_at_first_argument=0
  case "$command" in
${commandCases}
  esac

  COMPREPLY=()
  for ((index++; index < \${#words[@]}; index++)); do
    if [[ " $value_flags " == *" \${words[index]} "* ]]; then
      index=$((index + 1))
    elif [[ "\${words[index]}" == -- ]]; then
      return 0
    elif [[ "\${words[index]}" != -* && $ends_flags_at_first_argument == 1 ]]; then
      return 0
    fi
  done

  if [[ " $value_flags " == *" $previous "* ]]; then
    return 0
  fi

  if [[ -z "$command" && "$current" != -* ]]; then
    COMPREPLY=($(compgen -W "${commandNames}" -- "$current"))
    return 0
  fi

  COMPREPLY=($(compgen -W "$flags" -- "$current"))
}

complete -F _bell_completion ${programNames.join(' ')}`;
};

const formatZshFlagSpec = (flag: CompletionFlag): string =>
{
  return flag.takesValue ? `'--${flag.name}=:${flag.name}: '` : `'--${flag.name}'`;
};

const formatZshFlagLines = (flags: CompletionFlag[], indent: string): string =>
{
  return flags.map((flag) => `${indent}${formatZshFlagSpec(flag)}`).join('\n');
};

const formatZshCommandCase = (command: CompletionCommand): string =>
{
  const flagsEnd = command.endsFlagsAtFirstArgument ? `\n          flags_end=(-A '-*')` : '';

  return `        ${command.words.join('|')})
          command_flags=(
${formatZshFlagLines(command.flags, '            ')}
          )${flagsEnd}
          ;;`;
};

const formatZshScript = (model: CompletionModel): string =>
{
  const commandLines = model.commands
    .map((command) => `    ${quotePosixShellText(`${command.name}:${command.summary}`)}`)
    .join('\n');
  const commandCases = model.commands
    .filter((command) => command.flags.length > 0 || command.endsFlagsAtFirstArgument)
    .map(formatZshCommandCase)
    .join('\n');

  return `#compdef ${programNames.join(' ')}

# The completion of bell for zsh. Load it with: eval "$(bell completion zsh)"
_bell()
{
  local curcontext="$curcontext" state state_descr line
  typeset -A opt_args
  local -a global_flags commands command_flags flags_end

  global_flags=(
${formatZshFlagLines(model.globalFlags, '    ')}
  )
  commands=(
${commandLines}
  )

  _arguments -C -A '-*' $global_flags ': :->command' '*:: :->arguments'

  case $state in
    command)
      _describe -t commands 'bell command' commands
      ;;
    arguments)
      case $words[1] in
${commandCases}
      esac
      _arguments -S $flags_end $global_flags $command_flags '*: :'
      ;;
  esac
}

if [[ $funcstack[1] == _bell ]]; then
  _bell "$@"
else
  compdef _bell ${programNames.join(' ')}
fi`;
};

const formatFishFlagLine = (flag: CompletionFlag, condition: string): string =>
{
  const valueOption = flag.takesValue ? ' --exclusive' : '';

  return `    complete --command $program${condition} --long-option ${flag.name}${valueOption}`;
};

// As in bash, only a global option stands before the command, so only one skips the word of its value there.
const formatFishGlobalValueSkip = (globalFlags: CompletionFlag[]): string =>
{
  const valueFlags = globalFlags.filter((flag) => flag.takesValue);

  if (valueFlags.length === 0)
  {
    return '';
  }

  return `            case ${formatFlagWords(valueFlags)}
                set -e words[1]
`;
};

const formatFishFlagsEndCase = (command: CompletionCommand, globalFlags: CompletionFlag[]): string =>
{
  const valueFlagWords = formatValueFlagWords([...globalFlags, ...command.flags]);
  const valueSkip = valueFlagWords === ''
    ? ''
    : `                    case ${valueFlagWords}
                        set -e words[1]
`;

  return `        case ${command.words.join(' ')}
            set -e words[1]
            while set -q words[1]
                switch $words[1]
${valueSkip}                    case '-*'
                    case '*'
                        return 1
                end
                set -e words[1]
            end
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
  const lines = [...globalFlagLines, ...commandLines, ...commandFlagLines].join('\n');
  const flagsEndCases = model.commands
    .filter((command) => command.endsFlagsAtFirstArgument)
    .map((command) => formatFishFlagsEndCase(command, model.globalFlags))
    .join('');

  return `# The completion of bell for fish. Load it with: bell completion fish | source
# The words from the command of the line on: the first word after the program that is no option and no value of a
# global option.
function __bell_command_words
    set -l words (commandline -opc)
    set -e words[1]
    while set -q words[1]
        switch $words[1]
${formatFishGlobalValueSkip(model.globalFlags)}            case '-*'
            case '*'
                printf '%s\\n' $words
                return 0
        end
        set -e words[1]
    end
    return 1
end

function __bell_needs_command
    not __bell_command_words >/dev/null
end

# Whether an option of bell may follow. Behind -- fish itself offers none.
function __bell_takes_flags
    set -l words (__bell_command_words); or return 0
    switch $words[1]
${flagsEndCases}    end
    return 0
end

function __bell_command_is
    __bell_takes_flags; or return 1
    set -l words (__bell_command_words); or return 1
    contains -- $words[1] $argv
end

for program in ${programNames.join(' ')}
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
