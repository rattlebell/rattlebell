import type { CommandName } from '@rattlebell/contract/commands';

import { release } from 'node:os';

import { commandCatalogue } from '@rattlebell/contract/commands';

import type { Command, CommandEntry } from '../command.ts';

import { toCommandEntry } from '../command.ts';
import { addGlobalCommand } from './add-global.ts';
import { addCommand } from './add.ts';
import {
  advisoryChangeCommand,
  advisoryFileCommand,
  advisoryInfoCommand,
  advisoryLsCommand,
  advisoryWithdrawCommand,
} from './advisory.ts';
import { auditCommand } from './audit.ts';
import { bisectCommand } from './bisect.ts';
import { buildCommand } from './build.ts';
import { capabilitiesCommand } from './capabilities.ts';
import { checkCommand } from './check.ts';
import { buildCompletionCommand } from './completion.ts';
import { deprecateCommand } from './deprecate.ts';
import { diffCommand } from './diff.ts';
import { docsCommand } from './docs.ts';
import { buildDoctorCommand } from './doctor.ts';
import { fetchCommand } from './fetch.ts';
import { fmtCommand } from './fmt.ts';
import { infoCommand } from './info.ts';
import { initCommand } from './init.ts';
import { installCommand } from './install.ts';
import { lintCommand } from './lint.ts';
import { loginCommand } from './login.ts';
import { logoutCommand } from './logout.ts';
import { lsGlobalCommand } from './ls-global.ts';
import { lsCommand } from './ls.ts';
import { mcpCommand } from './mcp.ts';
import { mutateCommand } from './mutate.ts';
import { newCommand } from './new.ts';
import { outdatedGlobalCommand } from './outdated-global.ts';
import { outdatedCommand } from './outdated.ts';
import { packCommand } from './pack.ts';
import { proveCommand } from './prove.ts';
import { publishCommand } from './publish.ts';
import { removeGlobalCommand } from './remove-global.ts';
import { removeCommand } from './remove.ts';
import { runCommand } from './run.ts';
import { searchCommand } from './search.ts';
import { storePruneCommand } from './store.ts';
import { testCommand } from './test.ts';
import { toolchainRemoveCommand } from './toolchain-remove.ts';
import { toolchainInstallCommand, toolchainLsCommand } from './toolchain.ts';
import { treeCommand } from './tree.ts';
import { undeprecateCommand } from './undeprecate.ts';
import { unpublishCommand } from './unpublish.ts';
import { unyankCommand } from './unyank.ts';
import { updateGlobalCommand } from './update-global.ts';
import { updateCommand } from './update.ts';
import { versionCommand } from './version.ts';
import { whoamiCommand } from './whoami.ts';
import { whyCommand } from './why.ts';
import { xCommand } from './x.ts';
import { yankCommand } from './yank.ts';

const bindCatalogueCommand = <TName extends CommandName, TResult>(
  name: TName,
  implementation: Command<TName, TResult>,
): CommandEntry<TName> =>
{
  return toCommandEntry({ name: name, description: commandCatalogue[name], implementation: implementation });
};

const commandTable: { [TName in CommandName]: CommandEntry<TName>; } = {
  new: bindCatalogueCommand('new', newCommand),
  init: bindCatalogueCommand('init', initCommand),
  add: bindCatalogueCommand('add', addCommand),
  remove: bindCatalogueCommand('remove', removeCommand),
  install: bindCatalogueCommand('install', installCommand),
  fetch: bindCatalogueCommand('fetch', fetchCommand),
  update: bindCatalogueCommand('update', updateCommand),
  outdated: bindCatalogueCommand('outdated', outdatedCommand),
  diff: bindCatalogueCommand('diff', diffCommand),
  audit: bindCatalogueCommand('audit', auditCommand),
  capabilities: bindCatalogueCommand('capabilities', capabilitiesCommand),
  ls: bindCatalogueCommand('ls', lsCommand),
  tree: bindCatalogueCommand('tree', treeCommand),
  why: bindCatalogueCommand('why', whyCommand),
  docs: bindCatalogueCommand('docs', docsCommand),
  x: bindCatalogueCommand('x', xCommand),
  build: bindCatalogueCommand('build', buildCommand),
  run: bindCatalogueCommand('run', runCommand),
  test: bindCatalogueCommand('test', testCommand),
  check: bindCatalogueCommand('check', checkCommand),
  bisect: bindCatalogueCommand('bisect', bisectCommand),
  prove: bindCatalogueCommand('prove', proveCommand),
  mutate: bindCatalogueCommand('mutate', mutateCommand),
  fmt: bindCatalogueCommand('fmt', fmtCommand),
  lint: bindCatalogueCommand('lint', lintCommand),
  mcp: bindCatalogueCommand('mcp', mcpCommand),
  'toolchain install': bindCatalogueCommand('toolchain install', toolchainInstallCommand),
  'toolchain ls': bindCatalogueCommand('toolchain ls', toolchainLsCommand),
  'toolchain remove': bindCatalogueCommand('toolchain remove', toolchainRemoveCommand),
  'add -g': bindCatalogueCommand('add -g', addGlobalCommand),
  'ls -g': bindCatalogueCommand('ls -g', lsGlobalCommand),
  'outdated -g': bindCatalogueCommand('outdated -g', outdatedGlobalCommand),
  'update -g': bindCatalogueCommand('update -g', updateGlobalCommand),
  'remove -g': bindCatalogueCommand('remove -g', removeGlobalCommand),
  'store prune': bindCatalogueCommand('store prune', storePruneCommand),
  login: bindCatalogueCommand('login', loginCommand),
  logout: bindCatalogueCommand('logout', logoutCommand),
  whoami: bindCatalogueCommand('whoami', whoamiCommand),
  version: bindCatalogueCommand('version', versionCommand),
  pack: bindCatalogueCommand('pack', packCommand),
  publish: bindCatalogueCommand('publish', publishCommand),
  unpublish: bindCatalogueCommand('unpublish', unpublishCommand),
  yank: bindCatalogueCommand('yank', yankCommand),
  unyank: bindCatalogueCommand('unyank', unyankCommand),
  deprecate: bindCatalogueCommand('deprecate', deprecateCommand),
  undeprecate: bindCatalogueCommand('undeprecate', undeprecateCommand),
  'advisory file': bindCatalogueCommand('advisory file', advisoryFileCommand),
  'advisory change': bindCatalogueCommand('advisory change', advisoryChangeCommand),
  'advisory withdraw': bindCatalogueCommand('advisory withdraw', advisoryWithdrawCommand),
  'advisory ls': bindCatalogueCommand('advisory ls', advisoryLsCommand),
  'advisory info': bindCatalogueCommand('advisory info', advisoryInfoCommand),
  search: bindCatalogueCommand('search', searchCommand),
  info: bindCatalogueCommand('info', infoCommand),
  doctor: bindCatalogueCommand('doctor', buildDoctorCommand(release())),
  // bell completion reads the list when it runs, after the list is built.
  completion: bindCatalogueCommand('completion', buildCompletionCommand(() => commands)),
};

// Object.keys widens the keys of the catalogue to string; the catalogue holds no key beyond CommandName.
const commandNames = Object.keys(commandCatalogue) as CommandName[];

// In the order of the catalogue, which bell --help follows.
export const commands: CommandEntry[] = commandNames.map((name) =>
{
  return commandTable[name];
});
