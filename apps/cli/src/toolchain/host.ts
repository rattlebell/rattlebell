import type { BellError } from '@rattlebell/contract/errors';

const cpuFlagsLineExpression = /^flags\s*:(.*)$/mu;

const hasAvx2Flag = (cpuInfoText: string): boolean =>
{
  const flagsLine = cpuFlagsLineExpression.exec(cpuInfoText);

  const flags = flagsLine?.[1];

  if (flags === undefined)
  {
    return false;
  }

  return flags.trim().split(/\s+/u).includes('avx2');
};

const describeUnsupportedHost = (params: {
  platform: string;
  arch: string;
  cpuInfoText: string | null;
}): string | null =>
{
  if (params.platform !== 'linux' || params.arch !== 'x64')
  {
    return `${params.platform}/${params.arch}`;
  }

  if (params.cpuInfoText === null || !hasAvx2Flag(params.cpuInfoText))
  {
    return 'x86-64 Linux without AVX2';
  }

  return null;
};

// The commands that run the Rattle compiler on this machine.
export type CompilerCommandText = 'bell build' | 'bell check';

const supportedHostAdvice = {
  'bell build': 'Build on an x86-64 Linux machine with AVX2.',
  'bell check': 'Run `bell check` on an x86-64 Linux machine with AVX2.',
} as const satisfies Record<CompilerCommandText, string>;

// Null when the machine runs the Rattle compiler, else the error that says why it does not.
export const findHostFault = (params: {
  platform: string;
  arch: string;
  cpuInfoText: string | null;
  commandText: CompilerCommandText;
}): BellError | null =>
{
  const machine = describeUnsupportedHost(params);

  if (machine === null)
  {
    return null;
  }

  return {
    code: 'host-unsupported',
    message:
      `${params.commandText} runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is ${machine}.`,
    fix: `${
      supportedHostAdvice[params.commandText]
    } A local build in a container is planned next, for the two newest generations of Apple silicon MacBooks, and a remote build may follow, see https://rattlebell.com/roadmap.`,
  };
};
