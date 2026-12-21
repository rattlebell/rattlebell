import type { CommandOptions, CompletionShell } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';

import { listCommandNames } from '../command.ts';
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
  // Words that call the command too, such as i for install; the scripts take them, and offer only the name.
  aliases: string[];
  summary: string;
  flags: CompletionFlag[];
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

    // main.ts parses with allowNegative, and --no-<name> differs from leaving the flag out only where no default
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
    validatePlainWord(firstWord);
    const aliases = entries.flatMap((entry) => listCommandNames(entry).filter((name) => name !== entry.name));

    for (const alias of aliases)
    {
      validatePlainWord(alias);
    }

    const flags = entries.flatMap((entry) => buildCompletionFlags(entry.description.options));
    const uniqueFlags = [...new Map(flags.map((flag) => [flag.name, flag])).values()];

    return {
      name: firstWord,
      aliases: aliases,
      summary: entries[0]?.description.summary ?? '',
      flags: uniqueFlags,
    };
  });

  return { commands: commands, globalFlags: buildCompletionFlags(params.globalOptions) };
};

// The words after the program that select the command: its name, then its aliases.
const listCommandWords = (command: CompletionCommand): string[] =>
{
  return [command.name, ...command.aliases];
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
    `    ${listCommandWords(command).join('|')})`,
    `      flags="$flags ${formatFlagWords(command.flags)}"`,
  ];
  const valueFlagWords = formatValueFlagWords(command.flags);

  if (valueFlagWords !== '')
  {
    lines.push(`      value_flags="$value_flags ${valueFlagWords}"`);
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
    .filter((command) => command.flags.length > 0)
    .map(formatBashCommandCase)
    .join('\n');
  const commandNames = model.commands.map((command) => command.name).join(' ');

  return `# The completion of bell for bash. Load it with: eval "$(bell completionbash)"
_bell_completion()
{
  local current="\${COMP_WORDS[COMP_CWORD]}"
  local previous="\${COMP_WORDS[COMP_CWORD-1]}"
  local command=""
  local index
  for ((index = 1; index < COMP_CWORD; index++)); do
    case "\${COMP_WORDS[index]}" in
${formatBashGlobalValueSkip(model.globalFlags)}      -*) ;;
      *)
        command="\${COMP_WORDS[index]}"
        break
        ;;
    esac
  done

  local flags="${formatFlagWords(model.globalFlags)}"
  local value_flags="${formatValueFlagWords(model.globalFlags)}"
  case "$command" in
${commandCases}
  esac

  local flag
  for flag in $value_flags; do
    if [[ "$previous" == "$flag" ]]; then
      COMPREPLY=()
      return 0
    fi
  done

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
  return `        ${listCommandWords(command).join('|')})
          command_flags=(
${formatZshFlagLines(command.flags, '            ')}
          )
          ;;`;
};

const formatZshScript = (model: CompletionModel): string =>
{
  const commandLines = model.commands
    .map((command) => `    ${quotePosixShellText(`${command.name}:${command.summary}`)}`)
    .join('\n');
  const commandCases = model.commands
    .filter((command) => command.flags.length > 0)
    .map(formatZshCommandCase)
    .join('\n');

  return `#compdef ${programNames.join(' ')}

# The completion of bell for zsh. Load it with: eval "$(bell completionzsh)"
_bell()
{
  local curcontext="$curcontext" state state_descr line
  typeset -A opt_args
  local -a global_flags commands command_flags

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
      _arguments $global_flags $command_flags '*: :'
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

const formatFishScript = (model: CompletionModel): string =>
{
  const commandWords = model.commands.flatMap(listCommandWords).join(' ');
  const globalFlagLines = model.globalFlags.map((flag) => formatFishFlagLine(flag, ''));
  const commandLines = model.commands.map((command) =>
  {
    const description = quoteFishText(command.summary);

    return `    complete --command $program --condition __bell_needs_command --arguments ${command.name} --description ${description}`;
  });
  const commandFlagLines = model.commands.flatMap((command) =>
  {
    const condition = ` --condition '__fish_seen_subcommand_from ${listCommandWords(command).join(' ')}'`;

    return command.flags.map((flag) =>
    {
      return formatFishFlagLine(flag, condition);
    });
  });
  const lines = [...globalFlagLines, ...commandLines, ...commandFlagLines].join('\n');

  return `# The completion of bell for fish. Load it with: bell completionfish | source
function __bell_needs_command
    not __fish_seen_subcommand_from ${commandWords}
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
