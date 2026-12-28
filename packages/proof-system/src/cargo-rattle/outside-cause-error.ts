import type { BellError } from '@rattlebell/contract/errors';

// For a program of the toolchain that failed though no source of the project is at fault.
export const buildOutsideCauseError = (params: {
  code: 'build-failed' | 'format-failed';
  // The name of the program, with its command where it has several, such as `cargo-rattle build`.
  programText: string;
  cause: string;
}): BellError =>
{
  return {
    code: params.code,
    message: `${params.programText} failed for a cause outside the sources of the project: ${params.cause}`,
    fix: 'Fix the cause it names on this machine or in the toolchain, then run the same command again.',
  };
};
