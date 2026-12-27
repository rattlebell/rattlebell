import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { BuildMode } from '@rattlebell/proof-system/proof-system';

import type { TargetOptionText } from './build-target.ts';

import { formatTargetOption, parseTargetOption } from './build-target.ts';

type BuildCommandName = 'build' | 'run';

const modeOptionTexts = {
  development: '',
  release: ' --release',
} as const satisfies Record<BuildMode, string>;

type ModeOptionText = (typeof modeOptionTexts)[BuildMode];

type BuildCall = `${BuildCommandName}${ModeOptionText}${TargetOptionText}`;

// Which of its builds a project gets, as the options of the command pick it.
export type BuildVariant = {
  mode: BuildMode;
  target: CompilerTarget;
};

export const toBuildCall = (name: BuildCommandName, variant: BuildVariant): BuildCall =>
{
  return `${name}${modeOptionTexts[variant.mode]}${formatTargetOption(variant.target)}`;
};

// A command that builds, as it was called: its text keeps each option, so a fix names the command that failed.
export type BuildCommand = BuildVariant & {
  text: `bell ${BuildCall}`;
};

export const parseBuildCommand = (
  name: BuildCommandName,
  options: { release: boolean; target: string | null; },
): BellResult<BuildCommand> =>
{
  const target = parseTargetOption(options.target);

  if (!target.success)
  {
    return target;
  }

  const variant: BuildVariant = { mode: options.release ? 'release' : 'development', target: target.value };

  return { success: true, value: { ...variant, text: `bell ${toBuildCall(name, variant)}` } };
};
