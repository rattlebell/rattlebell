import type { CompilerPin, CompilerTarget } from '@rattlebell/contract/compilers';

import { parseCompilerPin } from '@rattlebell/contract/compilers';

import type { Command } from '../command.ts';
import type { ToolchainFolder } from '../lib/compiler-removal.ts';

import { refuseArguments } from '../command.ts';
import { removeStoredToolchain } from '../lib/compiler-removal.ts';
import { formatCount } from '../lib/format-count.ts';
import { buildStatus } from '../output/blocks.ts';
import { parseTargetOption } from '../resolve/build-target.ts';

type ToolchainRemoveResult = {
  pin: CompilerPin;
  target: CompilerTarget;
  onlyProofKit: boolean;
  isDryRun: boolean;
  folders: ToolchainFolder[];
};

export const toolchainRemoveCommand: Command<'toolchain remove', ToolchainRemoveResult> = {
  run: async (input, context) =>
  {
    const [text] = input.positionals;

    if (text === undefined || input.positionals.length !== 1)
    {
      return refuseArguments('toolchain remove', 'Name exactly one toolchain to remove.');
    }

    const pin = parseCompilerPin(text);

    if (!pin.success)
    {
      return pin;
    }

    const target = parseTargetOption(input.options.target);

    if (!target.success)
    {
      return target;
    }

    if (input.options['proof-kit'] && target.value === 'aarch64-darwin')
    {
      return refuseArguments('toolchain remove', 'There is no proof kit for macOS on Apple silicon.');
    }

    const choice = {
      pin: pin.value,
      target: target.value,
      onlyProofKit: input.options['proof-kit'],
      isDryRun: input.options['dry-run'],
    };
    const folders = await removeStoredToolchain({ ...choice, rootFolderPath: context.compilers.rootFolderPath });

    return folders.success ? { success: true, value: { ...choice, folders: folders.value } } : folders;
  },
  blocks: (result) =>
  {
    const part = result.onlyProofKit ? 'proof kit' : 'toolchain';
    const target = `${result.pin} on ${result.target}`;

    if (result.folders.length === 0)
    {
      return [buildStatus({ state: 'done', title: `No stored ${part} for ${target}` })];
    }

    const verb = result.isDryRun ? 'Would remove' : 'Removed';
    const count = formatCount(result.folders.length, 'folder', 'folders');

    return [buildStatus({
      state: 'done',
      title: `${verb} ${count} of ${target}`,
      lines: result.folders.map((folder) => folder.folderPath),
    })];
  },
};
