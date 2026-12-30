import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { BuildMode } from '@rattlebell/proof-system/proof-system';

import type { CallOptions } from '../lib/shell-arguments.ts';
import type { TargetOptionText } from './build-target.ts';

import { compilerTargetTexts } from '@rattlebell/contract/compilers';

import { listOptionWords, quoteShellArgument } from '../lib/shell-arguments.ts';
import { formatTargetOption, parseTargetOption } from './build-target.ts';

type BuildCommandName = 'build' | 'run';

const modeOptionTexts = {
  development: '',
  release: ' --release',
} as const satisfies Record<BuildMode, string>;

type ModeOptionText = (typeof modeOptionTexts)[BuildMode];

type CompilerOptionText = '' | ` --compiler ${string}`;

type BuildOptionText = `${'' | ' --check'}${ModeOptionText}${TargetOptionText}${CompilerOptionText}`;

type BuildCall<TName extends BuildCommandName> = `${TName}${BuildOptionText}`;

// Which of its builds a project gets, as the options of the command pick it.
export type BuildVariant = {
  mode: BuildMode;
  checkOnly?: true;
  target: CompilerTarget;
  // Absolute, the unpacked compiler of --compiler; null takes the one the project pins.
  compilerFolderPath: string | null;
};

const formatCompilerOption = (compilerFolderPath: string | null): CompilerOptionText =>
{
  return compilerFolderPath === null ? '' : ` --compiler ${quoteShellArgument(compilerFolderPath)}`;
};

export const toBuildCall = <TName extends BuildCommandName>(name: TName, variant: BuildVariant): BuildCall<TName> =>
{
  const check = name === 'build' && variant.checkOnly === true ? ' --check' : '';

  return `${name}${check}${modeOptionTexts[variant.mode]}${formatTargetOption(variant.target)}${
    formatCompilerOption(variant.compilerFolderPath)
  }`;
};

// A command that builds, as it was called: its text keeps each option and a name behind them, so a fix names the
// command that failed.
export type BuildCommand = BuildVariant & {
  text:
    | `bell ${BuildCall<BuildCommandName>}`
    | `bell ${BuildCall<'run'>} ${string}`
    | `bell ${BuildCall<'build'>} --bin ${string}`;
};

export const buildProgramCommand = (variant: BuildVariant, name: string): BuildCommand =>
{
  return { ...variant, text: `bell ${toBuildCall('build', variant)} --bin ${quoteShellArgument(name)}` };
};

export const buildNamedRunCommand = (params: {
  variant: BuildVariant;
  // Beside those of the variant.
  options: CallOptions;
  // Behind the options, such as the name of a program.
  words: string[];
}): BuildCommand =>
{
  const words = [...listOptionWords(params.options), ...params.words.map(quoteShellArgument)];

  return {
    mode: params.variant.mode,
    target: params.variant.target,
    compilerFolderPath: params.variant.compilerFolderPath,
    text: `bell ${toBuildCall('run', params.variant)} ${words.join(' ')}`,
  };
};

// The options of both commands that say how a program is built.
export type BuildOptions = {
  release: boolean;
  check?: boolean;
  target: string | null;
  compiler: string | null;
};

export const parseBuildCommand = (
  name: BuildCommandName,
  // Its folder of --compiler is absolute.
  options: BuildOptions,
): BellResult<BuildCommand> =>
{
  const target = parseTargetOption(options.target);

  if (!target.success)
  {
    return target;
  }

  if (options.compiler === '')
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: '--compiler needs the path of a compiler folder.',
        fix: 'Name the folder of an unpacked rattle-aarch64-macos archive, or leave out --compiler.',
      },
    };
  }

  const variant: BuildVariant = {
    ...(name === 'build' && options.check === true ? { checkOnly: true } : {}),
    mode: options.release ? 'release' : 'development',
    target: target.value,
    compilerFolderPath: options.compiler,
  };

  // For x86-64 Linux the pinned compiler is the one the platform accepts packages with, so no other takes its place.
  if (variant.compilerFolderPath !== null && variant.target !== 'aarch64-darwin')
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `--compiler takes a compiler for ${compilerTargetTexts['aarch64-darwin']}, and the call builds for ${
          compilerTargetTexts[variant.target]
        }.`,
        fix: `Run \`bell ${
          toBuildCall(name, { ...variant, target: 'aarch64-darwin' })
        }\` on a Mac with Apple silicon, or leave out --compiler to build with the toolchain the project pins.`,
      },
    };
  }

  return { success: true, value: { ...variant, text: `bell ${toBuildCall(name, variant)}` } };
};
