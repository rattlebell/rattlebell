import { PRODUCTION_ORIGIN } from './site.ts';

// The one home of what describes a command of bell: the CLI binds an implementation to each entry and prints its
// help and completion from it, and the docs generate the commands reference from it. Each text is a plain sentence,
// which the terminal and the page show alike.

// A boolean option whose default stands in when the arguments leave it out.
export type CommandOptionFlag = {
  type: 'boolean';
  default: boolean;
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
export type CommandOptionValue = {
  type: 'string';
  default: null;
  valueName: string;
  description: string;
};

export type CommandOption = CommandOptionFlag | CommandOptionSwitch | CommandOptionValue;

export type CommandOptions = Record<string, CommandOption>;

// The docs page a command links to, by its slug and its title.
export type CommandGuide = {
  title: string;
  slug: string;
};

export type CommandDescription<TOptions extends CommandOptions = CommandOptions> = {
  // Another name of one word for a command of one word, such as i for install; it equals no name of the catalogue,
  // no first word of a name, and no other alias.
  alias: string | null;
  summary: string;
  // The whole line, such as `bell add <name>[@<range>]...`.
  usage: string;
  options: TOptions;
  allowPositionals: boolean;
  guide: CommandGuide;
  // What the reference says beyond the summary and the options.
  note: string | null;
};

export const DEFAULT_REGISTRY_URL = PRODUCTION_ORIGIN;

export const COMPLETION_SHELLS = ['bash', 'zsh', 'fish'] as const;

export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

// Such as "bash, zsh, or fish".
export const completionShellChoices = new Intl.ListFormat('en', { style: 'long', type: 'disjunction' }).format(
  COMPLETION_SHELLS,
);

// One form of an option as the help and the reference list it, such as `--registry <url>` with what it does.
export type CommandOptionRow = {
  flag: string;
  description: string;
};

const formatCommandOptionFlag = (name: string, option: CommandOption): string =>
{
  return option.type === 'string' ? `--${name} <${option.valueName}>` : `--${name}`;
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
  registry: {
    type: 'string',
    default: null,
    valueName: 'url',
    description: `The registry, by default RATTLEBELL_REGISTRY or ${DEFAULT_REGISTRY_URL}.`,
  },
  help: {
    type: 'boolean',
    default: false,
    description: 'Print the general help, or with a command its usage and its options.',
  },
  version: {
    type: 'boolean',
    default: false,
    description: 'Print the version of bell, and name a newer one when npm holds it.',
  },
} as const satisfies CommandOptions;

const manifestGuide = { title: 'Manifest', slug: 'manifest' } as const satisfies CommandGuide;
const dependenciesGuide = { title: 'Dependencies', slug: 'dependencies' } as const satisfies CommandGuide;
const installingGuide = { title: 'Installing', slug: 'installing' } as const satisfies CommandGuide;
const buildingGuide = { title: 'Building', slug: 'building' } as const satisfies CommandGuide;
const checkingGuide = { title: 'Checking', slug: 'checking' } as const satisfies CommandGuide;
const provingGuide = { title: 'Proving', slug: 'proving' } as const satisfies CommandGuide;
const loggingInGuide = { title: 'Logging in', slug: 'logging-in' } as const satisfies CommandGuide;
const publishingGuide = { title: 'Publishing', slug: 'publishing' } as const satisfies CommandGuide;
const unpublishingGuide = { title: 'Unpublishing', slug: 'unpublishing' } as const satisfies CommandGuide;
const findingPackagesGuide = { title: 'Finding packages', slug: 'finding-packages' } as const satisfies CommandGuide;
const installTheCliGuide = { title: 'Install the CLI', slug: 'install-the-cli' } as const satisfies CommandGuide;

const buildTargetOption = <TDescription extends string>(description: TDescription) =>
{
  return { type: 'string', default: null, valueName: 'target', description: description } as const;
};

// In the order bell --help lists the commands.
export const commandCatalogue = {
  init: {
    alias: null,
    summary: 'Create rattlebell.json in the current folder.',
    usage: 'bell init',
    options: {},
    allowPositionals: false,
    guide: manifestGuide,
    note: null,
  },
  add: {
    alias: null,
    summary: 'Add dependencies to rattlebell.json and install them.',
    usage: 'bell add [--unsafe | --allow-failed-proof] <name>[@<range>]...',
    options: {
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
    alias: null,
    summary: 'Remove dependencies from rattlebell.json and install the rest.',
    usage: 'bell remove <name>...',
    options: {},
    allowPositionals: true,
    guide: dependenciesGuide,
    note: null,
  },
  install: {
    alias: 'i',
    summary: 'Resolve the dependencies, write rattlebell.lock, and link each package into the project.',
    usage: 'bell install [--frozen-lockfile | --no-frozen-lockfile]',
    options: {
      'frozen-lockfile': {
        type: 'boolean',
        default: null,
        description: 'Use rattlebell.lock as it stands and fail instead of changing it.',
        negatedDescription: 'Let the install change rattlebell.lock, also in CI.',
      },
    },
    allowPositionals: false,
    guide: installingGuide,
    note: 'The option has no default: left out, the lockfile is frozen when the environment sets CI.',
  },
  update: {
    alias: null,
    summary: 'Update the locked packages to the newest versions their ranges admit and install them.',
    usage: 'bell update [<name>...]',
    options: {},
    allowPositionals: true,
    guide: installingGuide,
    note: 'Without a name, every package is updated.',
  },
  outdated: {
    alias: null,
    summary: 'List the locked packages that are not on their newest version, with the version bell update would lock.',
    usage: 'bell outdated [<name>...]',
    options: {},
    allowPositionals: true,
    guide: installingGuide,
    note:
      'Without a name, every package locked from the registry is listed. It changes nothing: no rattlebell.lock, no package, no link.',
  },
  ls: {
    alias: null,
    summary: 'List the dependencies of the project with their locked versions.',
    usage: 'bell ls',
    options: {},
    allowPositionals: false,
    guide: installingGuide,
    note: null,
  },
  why: {
    alias: null,
    summary: 'Show every chain of dependencies that leads from the project to a package.',
    usage: 'bell why <name>',
    options: {},
    allowPositionals: true,
    guide: dependenciesGuide,
    note: null,
  },
  build: {
    alias: null,
    summary: 'Build the project and its dependencies with rattle.',
    usage: 'bell build [--print] [--target <target>]',
    options: {
      target: buildTargetOption(
        'The target to build for: x86_64-linux, which is the default, or aarch64-darwin, which builds natively on an Apple silicon Mac with a tested toolchain; its output is tested, not proved.',
      ),
      print: { type: 'boolean', default: false, description: 'Print the rattle build commands and run none.' },
    },
    allowPositionals: false,
    guide: buildingGuide,
    note: null,
  },
  check: {
    alias: null,
    summary: 'Prove the project and its dependencies in a verified build of Rattle through Bazel.',
    usage: 'bell check [--timeout <seconds>]',
    options: {
      timeout: {
        type: 'string',
        default: null,
        valueName: 'seconds',
        description:
          'Stop the build after this many seconds, a whole number from 1; the packages it did not decide are undecided.',
      },
    },
    allowPositionals: false,
    guide: checkingGuide,
    note:
      'It exits with 0 when every package is accepted, 2 when any is refused, and 3 when none is refused and any is undecided.',
  },
  prove: {
    alias: null,
    summary: 'Show every open goal of the project in seconds, by a trial of Rattle that gives no verdict.',
    usage: 'bell prove [--only <prefix>] [--default-tactic]',
    options: {
      only: {
        type: 'string',
        default: null,
        valueName: 'prefix',
        description: 'Try only the functions whose name starts with this prefix.',
      },
      'default-tactic': {
        type: 'boolean',
        default: false,
        description:
          'Write proofs/Lib.antt with a tactic that tries every goal, when the project has no such file, then prove.',
      },
    },
    allowPositionals: false,
    guide: provingGuide,
    note:
      'It exits with 0 when no goal is open, 2 when a goal or a hole is, and 1 when Rattle names a mistake in the project. The verdict comes from bell check alone.',
  },
  'toolchain install': {
    alias: null,
    summary: 'Install a prebuilt Rattle toolchain into the store and pin it in rattlebell.json and rattlebell.lock.',
    usage:
      'bell toolchain install [<rattle>] [--target <target>] [--proof-kit] [--frozen-lockfile | --no-frozen-lockfile]',
    options: {
      target: buildTargetOption(
        'The target of the toolchain: x86_64-linux, which is the default, or aarch64-darwin, which installs a tested toolchain, locks it beside the verified one, and pins nothing.',
      ),
      'proof-kit': {
        type: 'boolean',
        default: false,
        description:
          'Install the proof kit of the toolchain too, the Rattle tree with recorded results that bell check needs; it takes several gigabytes.',
      },
      'frozen-lockfile': {
        type: 'boolean',
        default: null,
        description: 'Use rattlebell.lock as it stands and fail instead of changing it.',
        negatedDescription: 'Let the install change rattlebell.lock, also in CI.',
      },
    },
    allowPositionals: true,
    guide: buildingGuide,
    note:
      'Without a commit, bell installs the toolchain rattlebell.json pins, else the newest the registry verified. --frozen-lockfile has no default: left out, the lockfile is frozen when the environment sets CI. With --proof-kit, a frozen install still writes no file and installs the kit the registry lists for the locked toolchain.',
  },
  'toolchain ls': {
    alias: null,
    summary:
      'List the Rattle toolchains the registry verified, newest first, which are installed, and the state of their proof kits, then the tested toolchains.',
    usage: 'bell toolchain ls',
    options: {},
    allowPositionals: false,
    guide: buildingGuide,
    note: null,
  },
  store: {
    alias: null,
    summary: 'Remove the packages of the store that no project links to.',
    usage: 'bell store prune [--dry-run]',
    options: {
      'dry-run': {
        type: 'boolean',
        default: false,
        description: 'List what the prune would remove and forget, and change nothing.',
      },
    },
    allowPositionals: true,
    guide: installingGuide,
    note: null,
  },
  login: {
    alias: null,
    summary: 'Log in to the registry through the browser and store the token.',
    usage: 'bell login',
    options: {},
    allowPositionals: false,
    guide: loggingInGuide,
    note: null,
  },
  logout: {
    alias: null,
    summary: 'Delete the stored token of the registry.',
    usage: 'bell logout',
    options: {},
    allowPositionals: false,
    guide: loggingInGuide,
    note: null,
  },
  whoami: {
    alias: null,
    summary: 'Show the account of the stored token.',
    usage: 'bell whoami',
    options: {},
    allowPositionals: false,
    guide: loggingInGuide,
    note: null,
  },
  version: {
    alias: null,
    summary: 'Raise the version of the package in rattlebell.json.',
    usage: 'bell version <major|minor|patch|<version>>',
    options: {},
    allowPositionals: true,
    guide: publishingGuide,
    note: null,
  },
  pack: {
    alias: null,
    summary: 'Pack the project into a tarball in the current folder.',
    usage: 'bell pack [--overwrite]',
    options: {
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
    alias: null,
    summary: 'Pack the project and publish it to the registry.',
    usage: 'bell publish [--dry-run]',
    options: {
      'dry-run': { type: 'boolean', default: false, description: 'Pack and check the package and publish nothing.' },
    },
    allowPositionals: false,
    guide: publishingGuide,
    note: null,
  },
  unpublish: {
    alias: null,
    summary: 'Unpublish a version of a package while its window is open.',
    usage: 'bell unpublish <name>@<version>',
    options: {},
    allowPositionals: true,
    guide: unpublishingGuide,
    note: null,
  },
  yank: {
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
    alias: null,
    summary: 'Take back the yank of a version, so that a new resolution may take it again.',
    usage: 'bell unyank <name>@<version>',
    options: {},
    allowPositionals: true,
    guide: unpublishingGuide,
    note: null,
  },
  search: {
    alias: null,
    summary: 'Search the registry for packages by the start of their name, by a keyword, or both.',
    usage: 'bell search [<query>] [--keyword <keyword>]',
    options: {
      keyword: {
        type: 'string',
        default: null,
        valueName: 'keyword',
        description:
          'Find the packages that index the keyword in its normal form, such as machine-learning for Machine Learning. With a query, only those whose name starts with it.',
      },
    },
    allowPositionals: true,
    guide: findingPackagesGuide,
    note: 'Without a query and a keyword it lists every package.',
  },
  info: {
    alias: null,
    summary: 'Show a package of the registry with its versions.',
    usage: 'bell info <name>',
    options: {},
    allowPositionals: true,
    guide: findingPackagesGuide,
    note: null,
  },
  completion: {
    alias: null,
    summary: `Print the completion script of bell for ${completionShellChoices}.`,
    usage: `bell completion <${COMPLETION_SHELLS.join('|')}>`,
    options: {},
    allowPositionals: true,
    guide: installTheCliGuide,
    note: null,
  },
} as const satisfies Record<string, CommandDescription>;

export type CommandCatalogue = typeof commandCatalogue;

export type CommandName = keyof CommandCatalogue;
