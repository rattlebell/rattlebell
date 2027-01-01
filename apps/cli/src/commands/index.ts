import type { CommandName } from '@rattlebell/contract/commands';

import { release } from 'node:os';

import { commandCatalogue } from '@rattlebell/contract/commands';

import type { Command, CommandContext, CommandEntry, FolderContext } from '../command.ts';

import { toCommandEntry } from '../command.ts';

// The catalogue alone describes the command for help, suggestions and completion. Load its implementation
// only after bell has picked the command and checked its arguments.
const bindCatalogueCommand = <TName extends CommandName, TResult, TContext = CommandContext>(
  name: TName,
  loadCommand: () => Promise<Command<TName, TResult, TContext>>,
): CommandEntry<TName, TContext> =>
{
  const description = commandCatalogue[name];

  return {
    name: name,
    description: description,
    execute: async (input, context) =>
    {
      const entry = toCommandEntry({ name: name, description: description, implementation: await loadCommand() });

      return entry.execute(input, context);
    },
  };
};

const bindFolderCommand = <TName extends CommandName, TResult>(
  name: TName,
  loadCommand: () => Promise<Command<TName, TResult, FolderContext>>,
): CommandEntry<TName> =>
{
  const entry = bindCatalogueCommand(name, loadCommand);

  return { ...entry, executeInFolder: entry.execute };
};

const commandTable: { [TName in CommandName]: CommandEntry<TName>; } = {
  new: bindCatalogueCommand('new', async () => (await import('./new.ts')).newCommand),
  init: bindCatalogueCommand('init', async () => (await import('./init.ts')).initCommand),
  add: bindCatalogueCommand('add', async () => (await import('./add.ts')).addCommand),
  remove: bindCatalogueCommand('remove', async () => (await import('./remove.ts')).removeCommand),
  install: bindCatalogueCommand('install', async () => (await import('./install.ts')).installCommand),
  fetch: bindCatalogueCommand('fetch', async () => (await import('./fetch.ts')).fetchCommand),
  update: bindCatalogueCommand('update', async () => (await import('./update.ts')).updateCommand),
  outdated: bindCatalogueCommand('outdated', async () => (await import('./outdated.ts')).outdatedCommand),
  diff: bindCatalogueCommand('diff', async () => (await import('./diff.ts')).diffCommand),
  audit: bindCatalogueCommand('audit', async () => (await import('./audit.ts')).auditCommand),
  capabilities: bindCatalogueCommand(
    'capabilities',
    async () => (await import('./capabilities.ts')).capabilitiesCommand,
  ),
  ls: bindCatalogueCommand('ls', async () => (await import('./ls.ts')).lsCommand),
  tree: bindCatalogueCommand('tree', async () => (await import('./tree.ts')).treeCommand),
  why: bindCatalogueCommand('why', async () => (await import('./why.ts')).whyCommand),
  docs: bindCatalogueCommand('docs', async () => (await import('./docs.ts')).docsCommand),
  x: bindCatalogueCommand('x', async () => (await import('./x.ts')).xCommand),
  build: bindCatalogueCommand('build', async () => (await import('./build.ts')).buildCommand),
  run: bindCatalogueCommand('run', async () => (await import('./run.ts')).runCommand),
  test: bindCatalogueCommand('test', async () => (await import('./test.ts')).testCommand),
  check: bindCatalogueCommand('check', async () => (await import('./check.ts')).checkCommand),
  bisect: bindCatalogueCommand('bisect', async () => (await import('./bisect.ts')).bisectCommand),
  prove: bindCatalogueCommand('prove', async () => (await import('./prove.ts')).proveCommand),
  mutate: bindCatalogueCommand('mutate', async () => (await import('./mutate.ts')).mutateCommand),
  strength: bindCatalogueCommand('strength', async () => (await import('./strength.ts')).strengthCommand),
  fmt: bindCatalogueCommand('fmt', async () => (await import('./fmt.ts')).fmtCommand),
  lint: bindCatalogueCommand('lint', async () => (await import('./lint.ts')).lintCommand),
  mcp: bindCatalogueCommand('mcp', async () => (await import('./mcp.ts')).mcpCommand),
  'toolchain install': bindCatalogueCommand(
    'toolchain install',
    async () => (await import('./toolchain.ts')).toolchainInstallCommand,
  ),
  'toolchain ls': bindCatalogueCommand('toolchain ls', async () => (await import('./toolchain.ts')).toolchainLsCommand),
  'toolchain remove': bindCatalogueCommand(
    'toolchain remove',
    async () => (await import('./toolchain-remove.ts')).toolchainRemoveCommand,
  ),
  'add -g': bindCatalogueCommand('add -g', async () => (await import('./add-global.ts')).addGlobalCommand),
  'ls -g': bindCatalogueCommand('ls -g', async () => (await import('./ls-global.ts')).lsGlobalCommand),
  'outdated -g': bindCatalogueCommand(
    'outdated -g',
    async () => (await import('./outdated-global.ts')).outdatedGlobalCommand,
  ),
  'update -g': bindCatalogueCommand('update -g', async () => (await import('./update-global.ts')).updateGlobalCommand),
  'remove -g': bindCatalogueCommand('remove -g', async () => (await import('./remove-global.ts')).removeGlobalCommand),
  'store prune': bindCatalogueCommand('store prune', async () => (await import('./store.ts')).storePruneCommand),
  'store ls': bindCatalogueCommand('store ls', async () => (await import('./store-list.ts')).storeListCommand),
  'store verify': bindCatalogueCommand(
    'store verify',
    async () => (await import('./store-verify.ts')).storeVerifyCommand,
  ),
  login: bindCatalogueCommand('login', async () => (await import('./login.ts')).loginCommand),
  logout: bindCatalogueCommand('logout', async () => (await import('./logout.ts')).logoutCommand),
  whoami: bindCatalogueCommand('whoami', async () => (await import('./whoami.ts')).whoamiCommand),
  version: bindCatalogueCommand('version', async () => (await import('./version.ts')).versionCommand),
  pack: bindCatalogueCommand('pack', async () => (await import('./pack.ts')).packCommand),
  publish: bindCatalogueCommand('publish', async () => (await import('./publish.ts')).publishCommand),
  unpublish: bindCatalogueCommand('unpublish', async () => (await import('./unpublish.ts')).unpublishCommand),
  yank: bindCatalogueCommand('yank', async () => (await import('./yank.ts')).yankCommand),
  unyank: bindCatalogueCommand('unyank', async () => (await import('./unyank.ts')).unyankCommand),
  deprecate: bindCatalogueCommand('deprecate', async () => (await import('./deprecate.ts')).deprecateCommand),
  undeprecate: bindCatalogueCommand('undeprecate', async () => (await import('./undeprecate.ts')).undeprecateCommand),
  'advisory file': bindCatalogueCommand(
    'advisory file',
    async () => (await import('./advisory.ts')).advisoryFileCommand,
  ),
  'advisory change': bindCatalogueCommand(
    'advisory change',
    async () => (await import('./advisory.ts')).advisoryChangeCommand,
  ),
  'advisory withdraw': bindCatalogueCommand(
    'advisory withdraw',
    async () => (await import('./advisory.ts')).advisoryWithdrawCommand,
  ),
  'advisory ls': bindCatalogueCommand('advisory ls', async () => (await import('./advisory.ts')).advisoryLsCommand),
  'advisory info': bindCatalogueCommand(
    'advisory info',
    async () => (await import('./advisory.ts')).advisoryInfoCommand,
  ),
  search: bindCatalogueCommand('search', async () => (await import('./search.ts')).searchCommand),
  functions: bindCatalogueCommand('functions', async () => (await import('./functions.ts')).functionsCommand),
  info: bindCatalogueCommand('info', async () => (await import('./info.ts')).infoCommand),
  doctor: bindCatalogueCommand('doctor', async () => (await import('./doctor.ts')).buildDoctorCommand(release())),
  // bell completion reads the list when it runs, after the list is built.
  completion: bindFolderCommand(
    'completion',
    async () => (await import('./completion.ts')).buildCompletionCommand(() => commands),
  ),
};

// Object.keys widens the keys of the catalogue to string; the catalogue holds no key beyond CommandName.
const commandNames = Object.keys(commandCatalogue) as CommandName[];

// In the order of the catalogue, which bell --help follows.
export const commands: CommandEntry[] = commandNames.map((name) =>
{
  return commandTable[name];
});
