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

// Null when the machine runs the Rattle compiler, else the error that says why it does not.
export const findHostFault = (params: {
  platform: string;
  arch: string;
  cpuInfoText: string | null;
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
      `bell build runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is ${machine}.`,
    fix:
      'Build on an x86-64 Linux machine with AVX2. A local build in a container is planned next, for the two newest generations of Apple silicon MacBooks, and a remote build may follow, see https://rattlebell.com/roadmap.',
  };
};
