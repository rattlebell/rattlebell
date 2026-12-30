import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';

import { compilerTargetSchema, PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';

const targetOptionTexts = {
  'x86_64-linux': '',
  'aarch64-darwin': ' --target aarch64-darwin',
} as const satisfies Record<CompilerTarget, string>;

export type TargetOptionText = (typeof targetOptionTexts)[CompilerTarget];

// What stands behind a command that is to take the target again; empty for the one it takes without the option.
export const formatTargetOption = (target: CompilerTarget): TargetOptionText =>
{
  return targetOptionTexts[target];
};

export const parseTargetOption = (text: string | null): BellResult<CompilerTarget> =>
{
  if (text === null)
  {
    return { success: true, value: PROVING_COMPILER_TARGET };
  }

  const target = compilerTargetSchema.safeParse(text);

  if (!target.success)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `There is no target "${text}". bell knows ${compilerTargetSchema.options.join(' and ')}.`,
        fix: `Name one of them, or leave out --target, which stands for ${PROVING_COMPILER_TARGET}.`,
      },
    };
  }

  return { success: true, value: target.data };
};

// Fetching without --target can bring both builds. A build command defaults to Linux.
export const parseFetchTarget = (text: string | null): BellResult<CompilerTarget | null> =>
{
  if (text === null)
  {
    return { success: true, value: null };
  }

  const target = parseTargetOption(text);

  return target.success
    ? target
    : {
      success: false,
      error: { ...target.error, fix: 'Name one of them, or leave out --target to use the defaults for this machine.' },
    };
};
