import { advisorySeverities, advisorySeverityChoices } from './advisories.ts';
import { compilerTargets } from './compiler-targets.ts';
import { formatChoices } from './format-choices.ts';
import { functionSearchScopes } from './function-search.ts';
import { packageSortChoices, packageSorts } from './package-search.ts';
import { PRODUCTION_ORIGIN } from './site.ts';
import { sourceExtensionChoices } from './source-language.ts';

// The one home of what describes a command of bell: the CLI binds an implementation to each entry and prints its
// help and completion from it, and the docs generate the commands reference from it. Each text is a plain sentence,
// which the terminal and the page show alike.

// A boolean option whose default stands in when the arguments leave it out.
export type CommandOptionFlag = {
  type: 'boolean';
  default: boolean;
  // One letter, such as g for -g beside --global.
  short?: string;
  description: string;
};

// A boolean option without a default, whose --no-<name> form differs from leaving it out.
export type CommandOptionSwitch = {
  type: 'boolean';
  default: null;
  description: string;
  // What the --no-<name> form does.
  negatedDescription: string;
};

// An option that takes a value, written as --<name> <valueName>.
export type CommandOptionValue =
  & {
    type: 'string';
    default: null;
    valueName: string;
    // Where a value is one of a fixed set of plain words, the shell can offer the same set the command reads.
    choices?: readonly string[];
    description: string;
  }
  & (
    // One value can hold a whole list. Refuse a second one, which would otherwise replace the first without a word.
    | { holdsList?: true; multiple?: never; }
    // With a repeatable option each occurrence contributes one value, in order.
    | { holdsList?: never; multiple: true; }
  );

export type CommandOption = CommandOptionFlag | CommandOptionSwitch | CommandOptionValue;

export type CommandOptions = Record<string, CommandOption>;

// The docs page a command links to, by its slug and its title.
export type CommandGuide = {
  title: string;
  slug: string;
};

// What the help lists the commands under, in its order.
export const commandGroupTitles = {
  project: 'Project',
  packages: 'Packages',
  toolchain: 'Toolchain',
  publish: 'Publish',
  registry: 'Registry',
  machine: 'Machine',
} as const;

export type CommandGroup = keyof typeof commandGroupTitles;

export type CommandDescription<TOptions extends CommandOptions = CommandOptions> = {
  group: CommandGroup;
  // Another name of as many words as the name, such as i for install; it equals no name of the catalogue, no first word
  // of a name, and no other alias.
  alias: string | null;
  summary: string;
  // The whole line, such as `bell add <name>[@<range>]...`.
  usage: string;
  options: TOptions;
  allowPositionals: boolean;
  // Set for a command that starts a program: where the arguments of the program start, which reach it unread.
  // 'first-argument' is right behind the first positional, a `--` included. 'first-argument-or-separator' is there too,
  // or behind the first `--` where that stands before every positional.
  programArgumentsStart?: 'first-argument' | 'first-argument-or-separator';
  guide: CommandGuide;
  // What the reference says beyond the summary and the options.
  note: string | null;
};

// The flag that leads from a command of the project to the one of the same word for the whole machine, a command of its
// own that is named with the short form, such as add -g, and that lists the flag as its first option.
export const machineFormOptions = {
  global: {
    type: 'boolean',
    default: false,
    short: 'g',
    description: 'Work on the commands of your user, not on the project.',
  },
} as const satisfies CommandOptions;

const localCompilerOptions = {
  compiler: {
    type: 'string',
    default: null,
    valueName: 'folder',
    description:
      'Use an unpacked Rattle Foundation compiler for --target aarch64-darwin. Only use a trusted folder. bell does not verify its contents against the registry.',
  },
} as const satisfies CommandOptions;

const keptCompilerOptions = {
  compiler: {
    ...localCompilerOptions.compiler,
    description:
      'On Apple silicon, use a trusted unpacked Rattle compiler for builds in this call. bell checks no registry digest for it.',
  },
} as const satisfies CommandOptions;

// Of each command that takes a published program without a project, where no file keeps what the option lifts.
const youngProgramOptions = {
  'allow-young': {
    type: 'boolean',
    default: false,
    description:
      'Take a version younger than 72 hours, with the packages below it. It lifts the age for this call alone, and no other rule. The fix of a security advisory needs no such option.',
  },
} as const satisfies CommandOptions;

export type SarifCommand = 'diff' | 'docs' | 'lint' | 'mutate' | 'strength';

const sarifOptions = {
  sarif: {
    type: 'string',
    default: null,
    valueName: 'file',
    description: 'Write a SARIF 2.1.0 report to this file after a complete run, also when a finding fails the job.',
  },
  overwrite: {
    type: 'boolean',
    default: false,
    description: 'Replace an existing file at the path given to --sarif.',
  },
} as const satisfies CommandOptions;

const outputFolderOptions = {
  'output-dir': {
    type: 'string',
    default: null,
    valueName: 'folder',
    description:
      'Write the file to this folder, creating missing folders as needed. A relative path starts in the current folder, where the file goes by default.',
  },
} as const satisfies CommandOptions;

// What the author of an advisory writes, which filing one and changing one take alike.
export const advisoryFieldOptions = {
  summary: {
    type: 'string',
    default: null,
    valueName: 'text',
    description: 'What the weakness is and what it does to a project that uses the package, in one line.',
  },
  affected: {
    type: 'string',
    default: null,
    valueName: 'ranges',
    holdsList: true,
    description:
      'The versions that hold the weakness, such as ">=1.0.0 <1.4.2": >= names the first affected version, and < the first fixed one. Leave out >= when the first version of the package is affected already, and < while no version is fixed. * stands for every version, and || joins several ranges in ascending order.',
  },
  severity: {
    type: 'string',
    default: null,
    valueName: 'severity',
    choices: advisorySeverities,
    description: `How bad the weakness is: ${advisorySeverityChoices}.`,
  },
  details: {
    type: 'string',
    default: null,
    valueName: 'text',
    description:
      'What else a reader should know, such as how to avoid the weakness without an update. It may have several lines.',
  },
  aliases: {
    type: 'string',
    default: null,
    valueName: 'ids',
    holdsList: true,
    description: 'The ids of the same weakness elsewhere, such as CVE-2026-12345, separated by blanks.',
  },
  references: {
    type: 'string',
    default: null,
    valueName: 'urls',
    holdsList: true,
    description: 'The https URLs of pages about the weakness, such as the fix, separated by blanks.',
  },
} as const satisfies CommandOptions;

export const DEFAULT_REGISTRY_URL = PRODUCTION_ORIGIN;

// Of a whole run of bell mutate: about 400 changes take less on a machine with four CPUs, and a large project can take
// hours.
export const DEFAULT_MUTATE_TIMEOUT_SECONDS = 1800;

export const MUTATION_KINDS = ['comparison', 'arithmetic', 'constant', 'condition', 'statement', 'result'] as const;

export const mutationKindChoices = formatChoices(MUTATION_KINDS);

export const COMPLETION_SHELLS = ['bash', 'zsh', 'fish'] as const;

export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

export const COMPLETION_LISTS = [
  'scripts',
  'packages',
  'dependencies',
  'programs',
  'tests',
  'run',
  'run-programs',
] as const;

export type CompletionList = (typeof COMPLETION_LISTS)[number];

// Such as "bash, zsh, or fish".
export const completionShellChoices = formatChoices(COMPLETION_SHELLS);

export const DOCS_FORMATS = ['markdown', 'html'] as const;

export type DocsFormat = (typeof DOCS_FORMATS)[number];

export const docsFormatChoices = formatChoices(DOCS_FORMATS);

// One form of an option as the help and the reference list it, such as `--registry <url>` with what it does.
export type CommandOptionRow = {
  flag: string;
  description: string;
};

const formatCommandOptionFlag = (name: string, option: CommandOption): string =>
{
  if (option.type === 'string')
  {
    return `--${name} <${option.valueName}>`;
  }

  if (option.default === null || option.short === undefined)
  {
    return `--${name}`;
  }

  return `-${option.short}, --${name}`;
};

const formatCommandOptionDescription = (option: CommandOption): string =>
{
  return option.default === null ? option.description : `${option.description} Default: ${String(option.default)}.`;
};

// A switch has no default, so its --no-<name> form follows on a row of its own.
export const buildCommandOptionRows = (options: CommandOptions): CommandOptionRow[] =>
{
  return Object.entries(options).flatMap(([name, option]): CommandOptionRow[] =>
  {
    const row = { flag: formatCommandOptionFlag(name, option), description: formatCommandOptionDescription(option) };

    if (option.type === 'boolean' && option.default === null)
    {
      return [row, { flag: `--no-${name}`, description: option.negatedDescription }];
    }

    return [row];
  });
};

// The options bell takes with every command, before the command or after it, in the order of bell --help.
export const globalCommandOptions = {
  json: { type: 'boolean', default: false, description: 'Print each event and the outcome as JSON.' },
  plain: {
    type: 'boolean',
    default: null,
    description: 'Use plain lines on a terminal and keep questions interactive.',
    negatedDescription: 'Use the usual terminal display even when RATTLEBELL_PLAIN is set.',
  },
  verbose: {
    type: 'boolean',
    default: false,
    description:
      'Print every line of the compiler and every package, where a count stands otherwise, and each known fact of an open goal whole.',
  },
  registry: {
    type: 'string',
    default: null,
    valueName: 'url',
    description: `The registry, by default RATTLEBELL_REGISTRY or ${DEFAULT_REGISTRY_URL}.`,
  },
  offline: {
    type: 'boolean',
    default: null,
    description: 'Send no request and take everything from this machine, by default when RATTLEBELL_OFFLINE is set.',
    negatedDescription: 'Use the network, also when RATTLEBELL_OFFLINE is set.',
  },
  help: {
    type: 'boolean',
    default: false,
    short: 'h',
    description: 'Print the general help, or with a command its usage and its options.',
  },
  version: {
    type: 'boolean',
    default: false,
    short: 'v',
    description: 'Print the version of bell, and name a newer one when npm holds it.',
  },
} as const satisfies CommandOptions;

const startingAProjectGuide = {
  title: 'Starting a project',
  slug: 'starting-a-project',
} as const satisfies CommandGuide;
const dependenciesGuide = { title: 'Dependencies', slug: 'dependencies' } as const satisfies CommandGuide;
const installingGuide = { title: 'Installing', slug: 'installing' } as const satisfies CommandGuide;
const offlineGuide = { title: 'Offline', slug: 'offline' } as const satisfies CommandGuide;
const toolchainsGuide = { title: 'Toolchains', slug: 'toolchains' } as const satisfies CommandGuide;
const buildingGuide = { title: 'Building', slug: 'building' } as const satisfies CommandGuide;
const runningGuide = { title: 'Running', slug: 'running' } as const satisfies CommandGuide;
const testingGuide = { title: 'Testing', slug: 'testing' } as const satisfies CommandGuide;
const publishedProgramsGuide = {
  title: 'Published programs',
  slug: 'published-programs',
} as const satisfies CommandGuide;
const checkingGuide = { title: 'Checking', slug: 'checking' } as const satisfies CommandGuide;
const findingABrokenUpdateGuide = {
  title: 'Finding a broken update',
  slug: 'finding-a-broken-update',
} as const satisfies CommandGuide;
const provingGuide = { title: 'Proving', slug: 'proving' } as const satisfies CommandGuide;
const formattingGuide = { title: 'Formatting', slug: 'formatting' } as const satisfies CommandGuide;
const strengthGuide = { title: 'Contract strength', slug: 'contract-strength' } as const satisfies CommandGuide;
const mutatingGuide = { title: 'Mutating', slug: 'mutating' } as const satisfies CommandGuide;
const lintingGuide = { title: 'Linting', slug: 'linting' } as const satisfies CommandGuide;
const mcpGuide = { title: 'MCP server', slug: 'mcp' } as const satisfies CommandGuide;
const comparingContractsGuide = {
  title: 'Comparing contracts',
  slug: 'comparing-contracts',
} as const satisfies CommandGuide;
const capabilitiesGuide = { title: 'Capabilities', slug: 'capabilities' } as const satisfies CommandGuide;
const documentingGuide = { title: 'Documenting', slug: 'documenting' } as const satisfies CommandGuide;
const loggingInGuide = { title: 'Logging in', slug: 'logging-in' } as const satisfies CommandGuide;
const publishingGuide = { title: 'Publishing', slug: 'publishing' } as const satisfies CommandGuide;
const unpublishingGuide = { title: 'Unpublishing', slug: 'unpublishing' } as const satisfies CommandGuide;
const deprecatingGuide = { title: 'Deprecating', slug: 'deprecating' } as const satisfies CommandGuide;
const advisoriesGuide = { title: 'Security advisories', slug: 'advisories' } as const satisfies CommandGuide;
const findingPackagesGuide = { title: 'Finding packages', slug: 'finding-packages' } as const satisfies CommandGuide;
const installTheCliGuide = { title: 'Install the CLI', slug: 'install-the-cli' } as const satisfies CommandGuide;

// In the order bell --help lists the commands.
export const commandCatalogue = {
  new: {
    group: 'project',
    alias: null,
    summary: 'Create a folder with a new project that bell check accepts as it stands.',
    usage: 'bell new [--bin] <name>',
    options: {
      bin: {
        type: 'boolean',
        default: false,
        description: 'Create a program with src/main.rt, not a library with src/lib.rt.',
      },
    },
    allowPositionals: true,
    guide: startingAProjectGuide,
    note:
      'The folder is named like the crate, so @acme/http stands in acme__http. Where something of that name stands already, the command ends and changes nothing.',
  },
  init: {
    group: 'project',
    alias: null,
    summary: 'Make the current folder a project, with the files of a new library where it holds no sources.',
    usage: 'bell init [--from [<file>]]',
    options: {
      // An option takes a value always or never, and the file behind --from may be left out, so it is a positional.
      from: {
        type: 'boolean',
        default: false,
        description:
          'Take the fields from the project file of another Rattle tool: maraca.toml, Seed.toml, rattlery.json, Rattle.json, BUILD.bazel, or BUILD. It lists what has no counterpart and what is left to decide, and changes no file of the other tool.',
      },
    },
    allowPositionals: true,
    guide: startingAProjectGuide,
    note:
      'The package is named like the folder, or with --from like the crate of the file. A file that stands in the folder stays as it is, and a folder that holds a rattlebell.json ends the command. Without a file, --from takes the first of its files that stands in the current folder.',
  },
  add: {
    group: 'packages',
    alias: null,
    summary: 'Add dependencies to rattlebell.json and install them.',
    usage: 'bell add (--path <folder> | [--allow-young] [--unsafe | --allow-failed-proof] <name>[@<range>]...)',
    options: {
      'path': {
        type: 'string',
        default: null,
        valueName: 'folder',
        description:
          'Add the package in this folder for local work. Keep its range for publishing if the project already declares one.',
      },
      'allow-young': {
        type: 'boolean',
        default: false,
        description:
          'Take versions younger than the minimum release age, and add each package that needs it to minimumReleaseAgeExclude in rattlebell.json. It lifts the age alone. The fix of a security advisory needs no such option.',
      },
      'unsafe': {
        type: 'boolean',
        default: false,
        description:
          'Add each package to unsafeDependencies, so the build takes it although the platform accepted no version of its range. It never takes a version the platform refused.',
      },
      'allow-failed-proof': {
        type: 'boolean',
        default: false,
        description:
          'Add one exact version the platform refused, written as <name>@<version>, to failedProofDependencies. It shows what failed and asks a person at a terminal to type the name of the package.',
      },
    },
    allowPositionals: true,
    guide: dependenciesGuide,
    note: null,
  },
  remove: {
    group: 'packages',
    alias: null,
    summary: 'Remove dependencies from rattlebell.json and install the rest.',
    usage: 'bell remove <name>...',
    options: {},
    allowPositionals: true,
    guide: dependenciesGuide,
    note: null,
  },
  install: {
    group: 'packages',
    alias: 'i',
    summary: 'Resolve the dependencies, write rattlebell.lock, and link each package into the project.',
    usage: 'bell install [--frozen-lockfile | --no-frozen-lockfile]',
    options: {
      'frozen-lockfile': {
        type: 'boolean',
        default: null,
        description: 'Use rattlebell.lock as it stands and fail instead of changing it.',
        negatedDescription:
          'Let the install change rattlebell.lock, also in CI. It also moves a project of bell before 0.9.0 over: it replaces a pin of that time by the newest release and writes the lockfile anew.',
      },
    },
    allowPositionals: false,
    guide: installingGuide,
    note: 'The option has no default: left out, the lockfile is frozen when the environment sets CI.',
  },
  fetch: {
    group: 'packages',
    alias: null,
    summary: 'Prepare for offline work by loading the packages, their documents and the locked toolchains.',
    usage: 'bell fetch [--packages-only | [--target <target>] [--build-only]]',
    options: {
      target: {
        type: 'string',
        default: null,
        valueName: 'target',
        choices: compilerTargets,
        description:
          'Fetch only the locked toolchain for x86_64-linux or aarch64-darwin. The Mac build needs no Docker image or proof kit.',
      },
      'packages-only': {
        type: 'boolean',
        default: false,
        description:
          'Load only package documents and tarballs for a frozen offline install. Leave out --target and --build-only.',
      },
      'build-only': {
        type: 'boolean',
        default: false,
        description: 'Prepare for builds and tests without downloading the proof kit.',
      },
    },
    allowPositionals: false,
    guide: offlineGuide,
    note:
      'It takes rattlebell.lock as it stands and changes no file of the project. By default it fetches the Linux toolchain with the locked proof kit and, on Apple silicon, any locked Mac build. The toolchain and its proof kit take several gigabytes. On a machine that runs the compiler in Docker, it also pulls the image. What this machine holds already is not loaded again, except the documents and the list of the toolchains, which can change.',
  },
  update: {
    group: 'packages',
    alias: null,
    summary: 'Update the locked packages to the newest versions their ranges admit and install them.',
    usage: 'bell update [--latest] [--no-weaker-contracts] [--dry-run] [--check] [<name>...]',
    options: {
      latest: {
        type: 'boolean',
        default: false,
        description:
          'Allow newer releases beyond the ranges of direct registry dependencies and write the ranges that changed. Keep overrides, local dependencies and waivers as declared.',
      },
      'weaker-contracts': {
        type: 'boolean',
        default: null,
        description: 'Take a version that weakens a contract too and warn of it, which an update does by default.',
        negatedDescription:
          'Take for each package the newest version that weakens no contract of the locked one, and say what this held back. A change nobody can judge counts as weaker, and so does a version whose contracts the registry does not serve.',
      },
      'dry-run': {
        type: 'boolean',
        default: false,
        description: 'Show the proposed package and range changes without installing or writing project files.',
      },
      check: {
        type: 'boolean',
        default: false,
        description: 'Do a dry run and exit with 2 if the lockfile or a dependency range would change.',
      },
    },
    allowPositionals: true,
    guide: installingGuide,
    note:
      'Without a name, every package is updated. It warns of each contract that breaks callers, promises less, or asks for more in the new versions, of each change nobody can judge, and of each package it could not compare, and refuses nothing for it. It compares texts and proves nothing.',
  },
  outdated: {
    group: 'packages',
    alias: null,
    summary: 'List the locked packages that are not on their newest version, with the version bell update would lock.',
    usage: 'bell outdated [<name>...]',
    options: {},
    allowPositionals: true,
    guide: installingGuide,
    note:
      'Without a name, a terminal shows the outdated direct dependencies and counts the indirect ones, which --verbose lists too. Everywhere else, and with --json, every outdated package is listed. It changes nothing: no rattlebell.lock, no package, no link.',
  },
  diff: {
    group: 'packages',
    alias: null,
    summary: 'Show what a caller can no longer rely on from one version of a package to another, by the contracts.',
    usage:
      'bell diff [--fail-on-weaker] [--sarif <file> [--overwrite]] [--against <folder> | --against-version <version> | <name>@<version> [<name>@<version>]]',
    options: {
      ...sarifOptions,
      'against-version': {
        type: 'string',
        default: null,
        valueName: 'version',
        description: 'Compare the project with this exact published version of the same package.',
      },
      'against': {
        type: 'string',
        default: null,
        valueName: 'folder',
        description: 'Compare the project with another checkout of the same package. The named folder comes first.',
      },
      'fail-on-weaker': {
        type: 'boolean',
        default: false,
        description: 'Fail when a change breaks callers or weakens a contract, for CI.',
      },
    },
    allowPositionals: true,
    guide: comparingContractsGuide,
    note:
      'The earlier version stands first, and one version alone is compared with the newest one. With no base or package arguments, compare the project with its newest published version and suggest a version raise. It compares texts and proves nothing, so a change can stay unknown. With --fail-on-weaker it exits with 2 when a change breaks callers or weakens a contract, and 3 when none does and any is unknown; without it, it exits with 0 whatever it finds.',
  },
  audit: {
    group: 'packages',
    alias: null,
    summary: 'List the locked packages known to be bad, with the path that brings each in and how to fix it.',
    usage: 'bell audit [--fix] [--severity <severity>]',
    options: {
      fix: {
        type: 'boolean',
        default: false,
        description:
          'Move each package a security advisory reaches to a version none reaches, within the ranges of the project, and install it. The nearest such version skips the minimum release age. It shows the plan first and asks at a terminal.',
      },
      severity: {
        type: 'string',
        default: null,
        valueName: 'severity',
        choices: advisorySeverities,
        description:
          `The lowest severity of a security advisory that ends the command with 2: ${advisorySeverityChoices}. A lower one is still listed, and --fix takes it too. Without it, every advisory counts.`,
      },
    },
    allowPositionals: false,
    guide: installingGuide,
    note:
      'Without --fix, it changes nothing. It exits with 0 when nothing is found, 2 when a security advisory reaches a locked version, or one is yanked, unpublished, not listed by its registry, or not accepted by the platform, 3 when the project only waives the platform check of a package, and 1 when nothing of status 2 is found and a package could not be checked, or when the command failed. With --fix, the status tells what is left after it.',
  },
  capabilities: {
    group: 'packages',
    alias: null,
    summary: 'List what each package of the project may do to the machine, as the Rattle compiler reads it.',
    usage: 'bell capabilities',
    options: {},
    allowPositionals: false,
    guide: capabilitiesGuide,
    note:
      'It names any IO, IO under a contract, and foreign code, each with the first function it comes from, and with --verbose with every one. What nobody can tell is shown as unknown. It changes no file of the project, and exits with 0 whatever a package may do.',
  },
  ls: {
    group: 'packages',
    alias: null,
    summary: 'List the dependencies of the project with their locked versions.',
    usage: 'bell ls',
    options: {},
    allowPositionals: false,
    guide: installingGuide,
    note: null,
  },
  tree: {
    group: 'packages',
    alias: null,
    summary: 'Show the dependencies of the project or of one package with their locked versions.',
    usage: 'bell tree [<name> [--invert]] [--depth <levels>] [--dot]',
    options: {
      invert: {
        type: 'boolean',
        default: false,
        description: 'Start at the named dependency and follow the packages that use it back to the project.',
      },
      depth: {
        type: 'string',
        default: null,
        valueName: 'levels',
        description:
          'Draw this many levels from the starting point in the chosen direction. Use 1 for direct dependencies or direct dependents alone. Without it, every level is drawn.',
      },
      dot: {
        type: 'boolean',
        default: false,
        description: 'Write the graph in Graphviz DOT, with one node per package and a line for each dependency.',
      },
    },
    allowPositionals: true,
    guide: dependenciesGuide,
    note:
      'A name starts the tree at that dependency, direct or indirect. It reads rattlebell.json and rattlebell.lock alone. With --json, the result holds the whole selected graph, also with --depth.',
  },
  why: {
    group: 'packages',
    alias: null,
    summary: 'Show every chain of dependencies that leads from the project to a package.',
    usage: 'bell why <name> [--shortest | --limit <chains>]',
    options: {
      limit: {
        type: 'string',
        default: null,
        valueName: 'chains',
        description: 'List at most this many chains, shortest first, and say whether more exist.',
      },
      shortest: {
        type: 'boolean',
        default: false,
        description: 'Show just the first of the shortest chains, as bell audit does.',
      },
    },
    allowPositionals: true,
    guide: dependenciesGuide,
    note: null,
  },
  docs: {
    group: 'packages',
    alias: null,
    summary: 'Show what the project or a package offers: each function with its contract and its documentation.',
    usage:
      'bell docs [<name>[@<version>]] [<path>] [--list | --contract-coverage [--fail-on-missing] [--sarif <file> [--overwrite]] | --format <format> [--output-dir <folder>] [--overwrite]]',
    options: {
      list: {
        type: 'boolean',
        default: false,
        description:
          'Show the paths of modules, types, traits and functions alone. Give a path to bell docs to read its declarations and contracts.',
      },
      'contract-coverage': {
        type: 'boolean',
        default: false,
        description: 'Count public functions with contract clauses and list those with none or an incomplete contract.',
      },
      'fail-on-missing': {
        type: 'boolean',
        default: false,
        description: 'With --contract-coverage, fail on a missing contract, an incomplete one or no public functions.',
      },
      sarif: {
        ...sarifOptions.sarif,
        description: 'With --contract-coverage, write a SARIF 2.1.0 report of the gaps to this file.',
      },
      format: {
        type: 'string',
        default: null,
        valueName: 'format',
        choices: DOCS_FORMATS,
        description:
          `Write a file and show nothing of it here: ${docsFormatChoices}. It is named like the crate and its version, and the HTML opens in a browser without a server and without the network.`,
      },
      ...outputFolderOptions,
      overwrite: {
        type: 'boolean',
        default: false,
        description: 'Replace an existing file written by --format or --sarif.',
      },
    },
    allowPositionals: true,
    guide: documentingGuide,
    note:
      'Without a name it shows the project. A name alone takes what the project has under it, the folder of a path dependency or the version rattlebell.lock locks, else the newest version the platform accepted, or the newest one while it accepted none. A path narrows the output to a function, a type, or a module, such as codec::decode; one that holds :: needs no name before it and is then a path in the project. It asks the registry first and compiles a version on this machine only where the registry holds no contracts of it. It proves nothing.',
  },
  x: {
    group: 'packages',
    alias: null,
    summary: 'Run a program of a published package without a project.',
    usage:
      'bell x [--allow-young] [--bin <program>] [--target <target> [--compiler <folder>]] [--yes] <name>[@<version>] [<argument>...]',
    options: {
      ...youngProgramOptions,
      bin: {
        type: 'string',
        default: null,
        valueName: 'program',
        description:
          'Run this program of the package. Without it, bell x starts the only program, or among several the one named like the package.',
      },
      target: {
        type: 'string',
        default: null,
        valueName: 'target',
        choices: compilerTargets,
        description:
          'Take the program for this target. x86_64-linux is the proved file, which macOS and Linux on another processor run in Docker, also without this option. aarch64-darwin builds the program from its source on a Mac with Apple silicon and starts it without Docker. Such a program is tested, not proved.',
      },
      ...localCompilerOptions,
      yes: {
        type: 'boolean',
        default: false,
        description:
          'Run code of the version without the question whether to allow it. The answer counts for this run alone.',
      },
    },
    allowPositionals: true,
    programArgumentsStart: 'first-argument',
    guide: publishedProgramsGuide,
    note:
      'Everything after the name of the package reaches the program unread, also --help and --, so an option of bell stands before the name. It exits with the status of the program, 128 plus the number of the signal where one ended it, and with 1 when the program did not start.',
  },
  build: {
    group: 'project',
    alias: null,
    summary: 'Build the project and its dependencies.',
    usage: 'bell build [--check] [--release] [--bin <program>] [--target <target>] [--compiler <folder>]',
    options: {
      check: {
        type: 'boolean',
        default: false,
        description: 'Check the sources without producing a program. Use bell check to prove the contracts.',
      },
      bin: {
        type: 'string',
        default: null,
        valueName: 'program',
        description: 'Build only this program of the project and what it needs. Leave other program files alone.',
      },
      release: {
        type: 'boolean',
        default: false,
        description:
          'Optimize each program, for production: the build takes longer, and the program runs faster. It stands in .rattlebell/release/, beside the one for development in .rattlebell/build/.',
      },
      target: {
        type: 'string',
        default: null,
        valueName: 'target',
        choices: compilerTargets,
        description:
          'Build for this target: x86_64-linux, which is the default, or aarch64-darwin, which builds the programs of the project natively on a Mac with Apple silicon. They are tested, not proved.',
      },
      ...localCompilerOptions,
    },
    allowPositionals: false,
    guide: buildingGuide,
    note: null,
  },
  run: {
    group: 'project',
    alias: null,
    summary: 'Run a script of rattlebell.json, or build and run a program of the project or of a direct dependency.',
    usage:
      'bell run [--release] [--bin <program>] [--package <package>] [--target <target>] [--compiler <folder>] [<name> [<argument>...] | -- <argument>...] | bell run --list [--package <package>]',
    options: {
      list: {
        type: 'boolean',
        default: false,
        description:
          'Show how to call each script and program of the project, or with --package each program of that installed dependency. Build and start nothing.',
      },
      release: {
        type: 'boolean',
        default: false,
        description: 'Build and run the optimized program, the one bell build --release makes.',
      },
      bin: {
        type: 'string',
        default: null,
        valueName: 'program',
        description:
          'Run this program of the project, by the name of its folder below bins/, also where a script has that name. It takes no name beside it. Without both, bell run starts the only program, or among several the one named like the package.',
      },
      package: {
        type: 'string',
        default: null,
        valueName: 'package',
        description:
          'Look for the name in this direct dependency alone, such as @acme/http, also where a script, a program of the project, or another dependency has it.',
      },
      target: {
        type: 'string',
        default: null,
        valueName: 'target',
        choices: compilerTargets,
        description:
          'Build and run for this target: x86_64-linux, which is the default and runs in Docker on a Mac, or aarch64-darwin, which a Mac with Apple silicon runs itself. A program for a Mac is tested, not proved.',
      },
      ...localCompilerOptions,
    },
    allowPositionals: true,
    programArgumentsStart: 'first-argument-or-separator',
    guide: runningGuide,
    note:
      'The name is a script of rattlebell.json, a program of the project, or a program of a direct dependency, and the first of them that has it wins. A script takes none of --release, --target, and --compiler. A program of a dependency is built on this machine from its installed source, and is not the file the registry proved. Everything after the name, or after a -- in its place, reaches the script or the program unread, also --help and --json. With a name, bell run downloads nothing, so a toolchain that is not installed ends it. It exits with the status of what it started, 128 plus the number of the signal where one ended it, and with 1 when nothing started.',
  },
  test: {
    group: 'project',
    alias: null,
    summary: 'Run the tests of the project, which try its code on some inputs and prove nothing.',
    usage:
      'bell test [--release] [--jobs <workers>] [--shard <index/count>] [--lib | --doc | --no-doc | --bin <program> | --test <file>] [--include-ignored | --ignored] [--list | --fail-on-empty] [--fail-fast] [--junit <file> [--overwrite]] [--skip <filter>]... [--exact] [<name>]',
    options: {
      'release': {
        type: 'boolean',
        default: false,
        description: 'Build tests and examples with the optimizations of a release build.',
      },
      'jobs': {
        type: 'string',
        default: null,
        valueName: 'workers',
        description:
          'Limit compiler threads, test functions and examples to this many at a time, from 1 to 256. Use 1 to run tests one at a time.',
      },
      'shard': {
        type: 'string',
        default: null,
        valueName: 'index/count',
        description:
          'Take one share of the test targets, such as 1/3 for the first of three. Use the same filters for every share. The count is at most 256.',
      },
      'lib': {
        type: 'boolean',
        default: false,
        description:
          'Run the tests in the library of the project and in its internal crates below crates/ alone, without the examples in their docs.',
      },
      'doc': {
        type: 'boolean',
        default: null,
        description:
          'Run only the examples in the docs of the library and of the internal crates below crates/. An example marked ignore stays out.',
        negatedDescription: 'Run the test functions in every selected target without the examples in the docs.',
      },
      'bin': {
        type: 'string',
        default: null,
        valueName: 'program',
        description: 'Run the tests in this program of the project alone, by the name bell run --bin knows it by.',
      },
      'test': {
        type: 'string',
        default: null,
        valueName: 'file',
        description: 'Run this file of tests/ alone, named without its ending, such as volume for tests/volume.rt.',
      },
      'include-ignored': {
        type: 'boolean',
        default: false,
        description: 'Run the tests marked with #[ignore] too, which are left out otherwise.',
      },
      'ignored': {
        type: 'boolean',
        default: false,
        description: 'Run only test functions marked with #[ignore]. Leave out the examples in the docs.',
      },
      'skip': {
        type: 'string',
        default: null,
        valueName: 'filter',
        multiple: true,
        description:
          'Exclude functions whose names contain this text. Repeat for more exclusions. With --exact, match full names. Leave out examples in the docs.',
      },
      'exact': {
        type: 'boolean',
        default: false,
        description:
          'Match the full name of a test function, such as tests::rounds. Leave out the examples in the docs.',
      },
      'list': {
        type: 'boolean',
        default: false,
        description: 'List the matching test names and their targets without running them. Includes ignored tests.',
      },
      'junit': {
        type: 'string',
        default: null,
        valueName: 'file',
        description: 'Write a JUnit XML report to this file after the run, also when a test failed.',
      },
      'overwrite': {
        type: 'boolean',
        default: false,
        description: 'Replace an existing file at the path given to --junit.',
      },
      'fail-fast': {
        type: 'boolean',
        default: false,
        description:
          'Finish the first target with a failing test, then skip later targets and examples. Leave out --list and --doc.',
      },
      'fail-on-empty': {
        type: 'boolean',
        default: false,
        description: 'Exit with 2 if no test ran, including when every selected test was left out.',
      },
    },
    allowPositionals: true,
    guide: testingGuide,
    note:
      'With a name, it runs the tests whose name holds that text. It runs the #[test] functions in src/, in the internal crates below crates/, in the programs below bins/, and in tests/, and the examples in the docs of the library and of each internal crate, never those of a dependency. It exits with 2 when a test failed or --fail-on-empty found no test to run, 1 for an error such as a mistake in the sources, and 0 otherwise. Beside the count it says what a bell check or a bell prove of the same sources proved before. It needs the toolchain 0.1.0-preview.4 or a newer one.',
  },
  check: {
    group: 'project',
    alias: null,
    summary: 'Prove the project and its dependencies with the pinned toolchain and give a verdict on each package.',
    usage: 'bell check [--timeout <seconds>]',
    options: {
      timeout: {
        type: 'string',
        default: null,
        valueName: 'seconds',
        description:
          'Stop the proof after this many seconds, a whole number from 1; every package is then undecided, also one with an open goal the proof had already reported.',
      },
    },
    allowPositionals: false,
    guide: checkingGuide,
    note:
      'It exits with 0 when every package is accepted, 2 when any is refused, and 3 when none is refused and any is undecided or uncheckable.',
  },
  bisect: {
    group: 'project',
    alias: null,
    summary:
      'Find which updated dependency, and which version of it, broke the proof of the project, and change no file.',
    usage: 'bell bisect --good <commit or lockfile> [--timeout <seconds>]',
    options: {
      good: {
        type: 'string',
        default: null,
        valueName: 'commit or lockfile',
        description:
          'An earlier rattlebell.lock the project was proved with: the path of the file, or a commit of git that holds it, such as HEAD~1. Only the versions of the packages move back to it; the sources stay as they are now. Required.',
      },
      timeout: {
        type: 'string',
        default: null,
        valueName: 'seconds',
        description:
          'Stop each proof after this many seconds, a whole number from 1; a proof that was stopped gives no answer. Each step is a full proof, and without this option it runs until it ends.',
      },
    },
    allowPositionals: false,
    guide: findingABrokenUpdateGuide,
    note:
      'It proves the sources as they are now with other versions of the packages. It changes no file of the project and nothing in git, and names the call of bell add that goes back. Each step is a full proof, as bell check makes it, so a large project can take an hour or more. It exits with 0 when the project proves as it stands, 2 when it found what broke the proof, 3 when a proof it needs gave no answer or the earlier versions cannot all be taken any more, 4 when the change lies in the project itself, 130 when Ctrl-C ended it, and 1 when the command failed.',
  },
  prove: {
    group: 'project',
    alias: null,
    summary: 'Show every open goal of the project, faster after the first run, without a verdict.',
    usage: 'bell prove [--default-tactic]',
    options: {
      'default-tactic': {
        type: 'boolean',
        default: false,
        description:
          'Write proofs/Lib.antt with a tactic that tries every goal, for the project and for each internal crate below crates/ that has no such file, then prove.',
      },
    },
    allowPositionals: false,
    guide: provingGuide,
    note:
      'It exits with 0 when every package is proved, 2 when goals are open and nothing else is wrong, and 1 for anything else, such as a mistake in the sources. The verdict comes from bell check alone.',
  },
  mutate: {
    group: 'project',
    alias: null,
    summary: 'Change the code in small ways, prove each change again, and list those the contracts still accept.',
    usage:
      'bell mutate [<function or file>...] [--kind <kind>]... [--shard <index/count>] [--max-mutants <count>] [--timeout <seconds>] [--list | --fail-on-survivors] [--sarif <file> [--overwrite]]',
    options: {
      ...sarifOptions,
      'list': {
        type: 'boolean',
        default: false,
        description: 'List the changes bell would select, without a proof or a proof kit.',
      },
      'kind': {
        type: 'string',
        default: null,
        valueName: 'kind',
        multiple: true,
        choices: MUTATION_KINDS,
        description:
          `Choose changes of this kind before splitting the run into shards. Repeat for more kinds. Takes ${mutationKindChoices}.`,
      },
      'shard': {
        type: 'string',
        default: null,
        valueName: 'index/count',
        description:
          'Take one share of the changes, such as 1/3 for the first of three. Each share has its own limits.',
      },
      'max-mutants': {
        type: 'string',
        default: null,
        valueName: 'count',
        description:
          'Try at most this many changes, a whole number from 1, spread over the functions; by default as many as the time lets in.',
      },
      'timeout': {
        type: 'string',
        default: null,
        valueName: 'seconds',
        description:
          `Stop after this many seconds, a whole number from 1, by default ${DEFAULT_MUTATE_TIMEOUT_SECONDS}, and show what is settled by then.`,
      },
      'fail-on-survivors': {
        type: 'boolean',
        default: false,
        description: 'Fail when the proof accepts a change, for CI.',
      },
    },
    allowPositionals: true,
    guide: mutatingGuide,
    note:
      'It changes copies alone, never a file of the project, and runs no changed program. A function is named by its path or the end of it, such as codec::encode; an argument that ends in .rt or .rs is a file. With --fail-on-survivors it exits with 2 when a change survives, and 3 when none does and any is undecided or was not reached in time; without it, it exits with 0 whatever it finds.',
  },
  strength: {
    group: 'project',
    alias: null,
    summary: 'Ask whether the contract of each public function fixes its result for a given input.',
    usage:
      'bell strength [<function>...] [--default-tactic] [--timeout <seconds>] [--fail-on-loose] [--sarif <file> [--overwrite]]',
    options: {
      'default-tactic': {
        type: 'boolean',
        default: false,
        description:
          'Before the check, write a missing proofs/Lib.antt with the default tactic in the project and each internal crate. Keep existing files.',
      },
      'timeout': {
        type: 'string',
        default: null,
        valueName: 'seconds',
        description: 'Stop the run after this many seconds, a whole number from 1. The default has no time limit.',
      },
      'fail-on-loose': {
        type: 'boolean',
        default: false,
        description:
          'Fail for a loose contract unless the author marked it loose on purpose. Report an incomplete check too.',
      },
      ...sarifOptions,
    },
    allowPositionals: true,
    guide: strengthGuide,
    note:
      'Name a function or Type::method. With no name it asks about every public function the tool supports. It needs the proof kit and compiler 0.1.0-preview.4 or newer. With --fail-on-loose it exits with 2 for an unmarked loose contract, otherwise 3 if a question stays open or there are no answers. Use bell check to verify the code.',
  },
  fmt: {
    group: 'project',
    alias: null,
    summary: 'Format the Rattle and AnTT sources of the project with the formatters of the pinned toolchain.',
    usage: 'bell fmt [--check] [--diff] [--stdin [<file>]]',
    options: {
      check: {
        type: 'boolean',
        default: false,
        description: 'Change nothing, and fail with the list of the files that are not formatted.',
      },
      diff: {
        type: 'boolean',
        default: false,
        description: 'Print a unified diff of what the formatter would change. Implies --check and writes no file.',
      },
      stdin: {
        type: 'boolean',
        default: false,
        description:
          `Format the text on stdin and print it on stdout, for an editor. The name of the file behind it says the language, ${sourceExtensionChoices}, and is not read; without one, the text is Rattle.`,
      },
    },
    allowPositionals: true,
    guide: formattingGuide,
    note:
      'It touches the files of the project alone, never a dependency. With --check it exits with 0 when every file is formatted, 2 when some are not and nothing else is wrong, and 1 for anything else, such as a file with a syntax error.',
  },
  lint: {
    group: 'project',
    alias: null,
    summary: 'Show the lints of the compiler for the project, first the contracts that say less than they seem to.',
    usage: 'bell lint [--allow-code-warnings] [--sarif <file> [--overwrite]]',
    options: {
      ...sarifOptions,
      'allow-code-warnings': {
        type: 'boolean',
        default: false,
        description:
          'Exit with 0 instead of 3 for warnings on code alone. Still show every lint and fail for a contract or a lint the project denies.',
      },
    },
    allowPositionals: false,
    guide: lintingGuide,
    note:
      'It lints the project and its programs, never a dependency, and needs the proof kit of the toolchain. It exits with 0 when there is no lint, 2 when there is one on a contract or one the project denies, 3 when there are only warnings on the code without --allow-code-warnings, and 1 when the command failed, such as for a mistake in the sources.',
  },
  mcp: {
    group: 'project',
    alias: null,
    summary: 'Let an AI agent work on the project through MCP: its contracts, its proofs, and its packages.',
    usage: 'bell mcp [--folder <path>]',
    options: {
      folder: {
        type: 'string',
        default: null,
        valueName: 'path',
        description:
          'The folder the server works in, by default the current one. A call may name a folder in it, and none outside it.',
      },
    },
    allowPositionals: false,
    guide: mcpGuide,
    note:
      'A client such as Claude Code starts it and speaks MCP with it over stdin and stdout, so it takes no --json and ends when its input ends. Its tools can add a package by the rules of bell add. None can publish, log in, or lower a check.',
  },
  'toolchain install': {
    group: 'toolchain',
    alias: null,
    summary: 'Install a Rattle toolchain into the store and pin it in rattlebell.json and rattlebell.lock.',
    usage:
      'bell toolchain install [<pin>] [--target <target>] [--proof-kit] [--frozen-lockfile | --no-frozen-lockfile]',
    options: {
      target: {
        type: 'string',
        default: null,
        valueName: 'target',
        choices: compilerTargets,
        description:
          'Install the toolchain for this target: x86_64-linux, which is the default, or aarch64-darwin, which bell build and bell run take on a Mac with the same option. rattlebell.lock then holds both.',
      },
      'proof-kit': {
        type: 'boolean',
        default: false,
        description:
          'Also install the proof kit for bell check, bell prove, bell lint, bell strength and bell mutate without --list. It takes several gigabytes.',
      },
      'frozen-lockfile': {
        type: 'boolean',
        default: null,
        description: 'Use rattlebell.lock as it stands and fail instead of changing it.',
        negatedDescription: 'Let the install change rattlebell.lock, also in CI.',
      },
    },
    allowPositionals: true,
    guide: toolchainsGuide,
    note:
      'A pin names a release, such as rattle-foundation@0.1.0-preview.3. Without one, bell installs the toolchain rattlebell.json pins, else the newest the registry lists. --frozen-lockfile has no default: left out, the lockfile is frozen when the environment sets CI.',
  },
  'toolchain ls': {
    group: 'toolchain',
    alias: null,
    summary:
      'List the Rattle toolchains of the registry, newest first, which are installed, and the state of their proof kits.',
    usage: 'bell toolchain ls [--local]',
    options: {
      local: {
        type: 'boolean',
        default: false,
        description: 'List stored builds, proof kits and incomplete downloads without a registry list.',
      },
    },
    allowPositionals: false,
    guide: toolchainsGuide,
    note: null,
  },
  'toolchain remove': {
    group: 'toolchain',
    alias: null,
    summary: 'Remove a downloaded toolchain from the store without changing project pins.',
    usage: 'bell toolchain remove <pin> [--target <target>] [--proof-kit] [--dry-run]',
    options: {
      target: {
        type: 'string',
        default: null,
        valueName: 'target',
        choices: compilerTargets,
        description: 'Remove the files for x86_64-linux, the default, or aarch64-darwin.',
      },
      'proof-kit': {
        type: 'boolean',
        default: false,
        description: 'Remove only the proof kit and keep the build.',
      },
      'dry-run': {
        type: 'boolean',
        default: false,
        description: 'List the folders that would go and keep them all.',
      },
    },
    allowPositionals: true,
    guide: toolchainsGuide,
    note:
      'Name one release, such as rattle-foundation@0.1.0-preview.3. Every project shares the store. A project that needs the toolchain again can download it on its next online run.',
  },
  version: {
    group: 'publish',
    alias: null,
    summary: 'Raise the version of the package in rattlebell.json.',
    usage: 'bell version <major|minor|patch|<version>>',
    options: {},
    allowPositionals: true,
    guide: publishingGuide,
    note: null,
  },
  pack: {
    group: 'publish',
    alias: null,
    summary: 'Pack the project into a tarball.',
    usage: 'bell pack [--output-dir <folder>] [--overwrite] | bell pack --verify <file>',
    options: {
      ...outputFolderOptions,
      verify: {
        type: 'string',
        default: null,
        valueName: 'file',
        description:
          'Compare this file with what bell would publish, without writing a tarball. Exit with 2 if the integrity differs.',
      },
      overwrite: {
        type: 'boolean',
        default: false,
        description: 'Replace a tarball of the same name and version in the folder.',
      },
    },
    allowPositionals: false,
    guide: publishingGuide,
    note: null,
  },
  publish: {
    group: 'publish',
    alias: null,
    summary: 'Pack the project and publish it to the registry.',
    usage: 'bell publish [--private | --public] [--dry-run] [--wait]',
    options: {
      'private': {
        type: 'boolean',
        default: false,
        description: 'Publish a new package for the readers of its scope alone, a beta by invitation.',
      },
      'public': { type: 'boolean', default: false, description: 'Publish a new package for everybody.' },
      'dry-run': { type: 'boolean', default: false, description: 'Pack and check the package and publish nothing.' },
      'wait': {
        type: 'boolean',
        default: false,
        description: 'Wait up to ten minutes for the platform to accept the published version.',
      },
    },
    allowPositionals: false,
    guide: publishingGuide,
    note:
      'With --wait, a published version without an acceptance gives exit status 2. The version is already published. A dry run skips the wait. A package keeps the visibility of its first version, so a later publish needs neither --private nor --public.',
  },
  unpublish: {
    group: 'publish',
    alias: null,
    summary: 'Unpublish a version of a package while its window is open.',
    usage: 'bell unpublish <name>@<version>',
    options: {},
    allowPositionals: true,
    guide: unpublishingGuide,
    note: null,
  },
  yank: {
    group: 'publish',
    alias: null,
    summary: 'Yank a version of a package, so that a new resolution no longer takes it.',
    usage: 'bell yank <name>@<version> --message <message>',
    options: {
      message: {
        type: 'string',
        default: null,
        valueName: 'message',
        description:
          'Why the version is yanked, such as which version to take instead, in one line. Every install that keeps the version from its lockfile shows it. Required.',
      },
    },
    allowPositionals: true,
    guide: unpublishingGuide,
    note:
      'A yanked version keeps its number and its tarball, and a lockfile that holds it still installs it. Yanking a version that is yanked already replaces its message.',
  },
  unyank: {
    group: 'publish',
    alias: null,
    summary: 'Take back the yank of a version, so that a new resolution may take it again.',
    usage: 'bell unyank <name>@<version>',
    options: {},
    allowPositionals: true,
    guide: unpublishingGuide,
    note: null,
  },
  deprecate: {
    group: 'publish',
    alias: null,
    summary: 'Deprecate a package or a range of its versions, so that every project that uses it reads your message.',
    usage: 'bell deprecate <name>[@<range>] --message <text> [--successor <name>]',
    options: {
      message: {
        type: 'string',
        default: null,
        valueName: 'text',
        description:
          'Why not to use it any more, such as what replaces it, in one line. Every install of a deprecated version shows it. Required.',
      },
      successor: {
        type: 'string',
        default: null,
        valueName: 'name',
        description:
          'The package to use instead, such as @acme/fetch, which each such install names beside the message.',
      },
    },
    allowPositionals: true,
    guide: deprecatingGuide,
    note:
      'Without a range, it marks every published version. A deprecated version still installs, and a new resolution still takes it. A version published later is not deprecated. Deprecating a version that is deprecated already replaces its message and its successor.',
  },
  undeprecate: {
    group: 'publish',
    alias: null,
    summary: 'Take back the deprecation of a package or of a range of its versions.',
    usage: 'bell undeprecate <name>[@<range>]',
    options: {},
    allowPositionals: true,
    guide: deprecatingGuide,
    note: 'Without a range, it takes back the deprecation of every version.',
  },
  'advisory file': {
    group: 'publish',
    alias: null,
    summary: 'File a security advisory for a package, which names the versions that hold a weakness.',
    usage:
      'bell advisory file <name> --summary <text> --affected <ranges> --severity <severity> [--details <text>] [--aliases <ids>] [--references <urls>] [--yes]',
    options: {
      ...advisoryFieldOptions,
      yes: {
        type: 'boolean',
        default: false,
        description: 'File the advisory without the question, such as in a script.',
      },
    },
    allowPositionals: true,
    guide: advisoriesGuide,
    note:
      'The advisory is public at once. It can be changed and withdrawn, but not deleted. Report a weakness nobody knows yet to the owner of the package in private first.',
  },
  'advisory change': {
    group: 'publish',
    alias: null,
    summary: 'Change what a security advisory says, and leave the rest of it as it is.',
    usage:
      'bell advisory change <id> [--summary <text>] [--affected <ranges>] [--severity <severity>] [--details <text>] [--aliases <ids>] [--references <urls>]',
    options: advisoryFieldOptions,
    allowPositionals: true,
    guide: advisoriesGuide,
    note:
      'It takes at least one option, and each replaces the whole field. An empty value, such as --details "", clears the details, the aliases, or the references. A withdrawn advisory can be changed too, for instance to say why it was withdrawn.',
  },
  'advisory withdraw': {
    group: 'publish',
    alias: null,
    summary: 'Withdraw a security advisory for good, such as one filed by mistake.',
    usage: 'bell advisory withdraw <id>',
    options: {},
    allowPositionals: true,
    guide: advisoriesGuide,
    note:
      'The advisory stays readable, marked as withdrawn, and reaches no version any more. Nothing takes a withdrawal back.',
  },
  'advisory ls': {
    group: 'publish',
    alias: null,
    summary: 'List the security advisories of a package, the withdrawn ones too.',
    usage: 'bell advisory ls <name>',
    options: {},
    allowPositionals: true,
    guide: advisoriesGuide,
    note: null,
  },
  'advisory info': {
    group: 'publish',
    alias: null,
    summary: 'Show everything a security advisory says.',
    usage: 'bell advisory info <id>',
    options: {},
    allowPositionals: true,
    guide: advisoriesGuide,
    note: null,
  },
  search: {
    group: 'registry',
    alias: null,
    summary: 'Search the registry for packages by name, keyword, owner, or description, the closest match first.',
    usage: 'bell search [<word>...] [--keyword <keyword>] [--sort <ranking>] [--all]',
    options: {
      keyword: {
        type: 'string',
        default: null,
        valueName: 'keyword',
        description:
          'Find the packages that index the keyword in its normal form, such as machine-learning for Machine Learning. With a word, only those of them that match it.',
      },
      sort: {
        type: 'string',
        default: null,
        valueName: 'ranking',
        choices: packageSorts,
        description: `Without a word, list the first page by ${packageSortChoices}. May be combined with --keyword.`,
      },
      all: {
        type: 'boolean',
        default: false,
        description:
          'Follow every page the registry offers for the words or ranking. Without either, bell already lists every package.',
      },
    },
    allowPositionals: true,
    guide: findingPackagesGuide,
    note:
      'A package matches when each word is the start of one of its words, such as pars of parser. Without a word or --sort it lists every package by name.',
  },
  functions: {
    group: 'registry',
    alias: null,
    summary: 'Search the registry for functions by their contracts, names, and types, the closest match first.',
    usage: 'bell functions [<word>...] [--takes <type>] [--returns <type>] [--within <scope>] [--all]',
    options: {
      takes: {
        type: 'string',
        default: null,
        valueName: 'type',
        description:
          'Find the functions with a parameter of the type, in quotes and without its modules, such as "&[_]". _ stands for any type, and nothing behind it counts.',
      },
      returns: {
        type: 'string',
        default: null,
        valueName: 'type',
        description:
          'Find the functions with a result of the type, such as "Option<usize>", read as --takes reads one.',
      },
      within: {
        type: 'string',
        default: null,
        valueName: 'scope',
        choices: functionSearchScopes,
        description:
          'Where the words have to stand: anywhere in the function, or with clause all of them in one clause of its contract. Default: function.',
      },
      all: {
        type: 'boolean',
        default: false,
        description: 'Follow every page the registry offers. Each page counts as one search.',
      },
    },
    allowPositionals: true,
    guide: findingPackagesGuide,
    note:
      'A function matches when each word is the start of a name in it or of a part of one, such as sorted of is_sorted. The search compares texts and decides nothing about what a contract implies.',
  },
  info: {
    group: 'registry',
    alias: null,
    summary: 'Show a package of the registry with its versions.',
    usage: 'bell info <name>[@<version>] [--stats]',
    options: {
      stats: {
        type: 'boolean',
        default: false,
        description: 'Ask for the likes of the package and the contract score of its newest accepted version.',
      },
    },
    allowPositionals: true,
    guide: findingPackagesGuide,
    note:
      'With an exact version, show that version and the latest run of its platform check, including any unproved goals.',
  },
  login: {
    group: 'registry',
    alias: null,
    summary: 'Log in to the registry through the browser and store the token.',
    usage: 'bell login',
    options: {},
    allowPositionals: false,
    guide: loggingInGuide,
    note: null,
  },
  logout: {
    group: 'registry',
    alias: null,
    summary: 'Delete the stored token of the registry.',
    usage: 'bell logout',
    options: {},
    allowPositionals: false,
    guide: loggingInGuide,
    note: null,
  },
  whoami: {
    group: 'registry',
    alias: null,
    summary: 'Show the account of the stored token.',
    usage: 'bell whoami',
    options: {},
    allowPositionals: false,
    guide: loggingInGuide,
    note: null,
  },
  'add -g': {
    group: 'machine',
    alias: 'install -g',
    summary: 'Keep the programs of a published package as commands of your user.',
    usage:
      'bell add -g [--allow-young] [--compiler <folder>] [--yes] ([--bin <program>] <name>[@<version>] | --from <file>)',
    options: {
      ...machineFormOptions,
      ...youngProgramOptions,
      ...keptCompilerOptions,
      from: {
        type: 'string',
        default: null,
        valueName: 'file',
        description: 'Restore versions and program choices from a file of bell ls -g --export.',
      },
      bin: {
        type: 'string',
        default: null,
        valueName: 'program',
        description:
          'Keep this program of the package, beside those it is kept with already. Without it, every program of the package becomes a command.',
      },
      yes: {
        type: 'boolean',
        default: false,
        description:
          'Keep the programs without the question whether to allow code of the version. The answer counts for this run alone.',
      },
    },
    allowPositionals: true,
    guide: publishedProgramsGuide,
    note:
      'The commands stand in ~/.local/bin, or the folder RATTLEBELL_BIN_DIR names, and a command of others is never replaced. The version stays until bell update -g.',
  },
  'ls -g': {
    group: 'machine',
    alias: null,
    summary: 'List the kept packages with their versions and the commands of each.',
    usage: 'bell ls -g [--export]',
    options: {
      ...machineFormOptions,
      export: {
        type: 'boolean',
        default: false,
        description: 'Write a portable JSON list for bell add -g --from, without paths or approvals.',
      },
    },
    allowPositionals: false,
    guide: publishedProgramsGuide,
    note: 'It asks no registry.',
  },
  'outdated -g': {
    group: 'machine',
    alias: null,
    summary: 'List the kept packages that are not up to date, with the version bell update -g would move them to.',
    usage: 'bell outdated -g [--compiler <folder>] [<name>...]',
    options: { ...machineFormOptions, ...keptCompilerOptions },
    allowPositionals: true,
    guide: publishedProgramsGuide,
    note:
      'Without a name, every kept package is checked. It changes nothing: no command, no program, no record. It exits with 1 when bell update -g would fail for one of them.',
  },
  'update -g': {
    group: 'machine',
    alias: null,
    summary: 'Move the kept packages to the newest version bell takes now.',
    usage: 'bell update -g [--compiler <folder>] [--dry-run] [--yes] [<name>...]',
    options: {
      ...machineFormOptions,
      ...keptCompilerOptions,
      'dry-run': {
        type: 'boolean',
        default: false,
        description: 'Show what the update would do to each package and its commands, ask nothing, and change nothing.',
      },
      yes: {
        type: 'boolean',
        default: false,
        description:
          'Update without the question whether to allow code of each new version. The answer counts for this run alone.',
      },
    },
    allowPositionals: true,
    guide: publishedProgramsGuide,
    note:
      'Without a name, every kept package is updated, also one added with an exact version. It exits with 1 when one of them failed; the others are updated all the same.',
  },
  'remove -g': {
    group: 'machine',
    alias: null,
    summary: 'Take the commands of kept packages away.',
    usage: 'bell remove -g <name>...',
    options: machineFormOptions,
    allowPositionals: true,
    guide: publishedProgramsGuide,
    note: 'It takes away only links bell made, and asks no registry.',
  },
  'store prune': {
    group: 'machine',
    alias: null,
    summary: 'Remove unlinked packages or unused program files.',
    usage: 'bell store prune [--programs] [--dry-run]',
    options: {
      programs: {
        type: 'boolean',
        default: false,
        description: 'Prune only stored programs. Keep the files of global commands. Use --dry-run to see space usage.',
      },
      'dry-run': {
        type: 'boolean',
        default: false,
        description: 'List what the prune would remove and forget, and change nothing.',
      },
    },
    allowPositionals: false,
    guide: installingGuide,
    note: null,
  },
  'store ls': {
    group: 'machine',
    alias: null,
    summary: 'List stored package versions and how many projects link to each copy.',
    usage: 'bell store ls [<name>] [--size] [--projects]',
    options: {
      size: {
        type: 'boolean',
        default: false,
        description: 'Measure the files and links of each listed copy and show the total size.',
      },
      projects: {
        type: 'boolean',
        default: false,
        description: 'Show the folders of the recorded projects that link to each copy.',
      },
    },
    allowPositionals: true,
    guide: installingGuide,
    note:
      'It works offline, outside a project too, and changes nothing. A zero count means no recorded project links to that copy. See bell store prune --dry-run for what a prune would remove.',
  },
  'store verify': {
    group: 'machine',
    alias: null,
    summary: 'Compare stored packages with the tarballs the project locks.',
    usage: 'bell store verify [<name>] [--repair]',
    options: {
      repair: {
        type: 'boolean',
        default: false,
        description: 'Replace missing or changed packages in the shared store with checked copies.',
      },
    },
    allowPositionals: true,
    guide: installingGuide,
    note:
      'Downloads the locked registry packages, or only the one named. It skips path dependencies and exits with 1 for differences left unrepaired.',
  },
  doctor: {
    group: 'machine',
    alias: null,
    summary: 'Look for problems of this machine that stop bell or a kept program.',
    usage: 'bell doctor [--target <target> [--compiler <folder>]] [--project [--build-only | --packages-only]]',
    options: {
      'target': {
        type: 'string',
        default: null,
        valueName: 'target',
        choices: compilerTargets,
        description:
          'Check the compiler for x86_64-linux or aarch64-darwin. With --project, check the files for that target. Skip published and globally installed programs.',
      },
      'compiler': {
        type: 'string',
        default: null,
        valueName: 'folder',
        description:
          'With --target aarch64-darwin, check the layout of an unpacked Rattle Foundation compiler without running it. With --project, check the packages alone in the store.',
      },
      'packages-only': {
        type: 'boolean',
        default: false,
        description:
          'With --project, check just the package documents and tarballs. Skip machine checks. Leave out --target and --build-only.',
      },
      'build-only': {
        type: 'boolean',
        default: false,
        description: 'With --project, check the files needed by bell fetch --build-only. Skip the proof kit.',
      },
      'project': {
        type: 'boolean',
        default: false,
        description: 'Also check what this machine holds for the nearest project to work offline.',
      },
    },
    allowPositionals: false,
    guide: installTheCliGuide,
    note:
      'It works offline, reads a project only with --project, and changes nothing. It exits with 1 when it finds a problem.',
  },
  completion: {
    group: 'machine',
    alias: null,
    summary: `Print the completion script of bell for ${completionShellChoices}.`,
    usage: `bell completion <${COMPLETION_SHELLS.join('|')}> | bell completion --list <${COMPLETION_LISTS.join('|')}>`,
    options: {
      list: {
        type: 'string',
        default: null,
        valueName: 'kind',
        choices: COMPLETION_LISTS,
        description:
          'List names of the nearest project for the shell. Use packages for direct dependencies or dependencies for all reachable ones. Use run for scripts and programs, run-programs for programs a script does not hide.',
      },
    },
    allowPositionals: true,
    guide: installTheCliGuide,
    note: null,
  },
} as const satisfies Record<string, CommandDescription>;

export type CommandCatalogue = typeof commandCatalogue;

export type CommandName = keyof CommandCatalogue;
