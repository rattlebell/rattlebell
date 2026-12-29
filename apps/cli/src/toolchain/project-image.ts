import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { LockedArchives } from '../lib/compiler-store.ts';
import type { DockerCall } from './docker/client.ts';
import type { CompilerCommandText, CompilerRoute, HostUser } from './host.ts';

import { compilerImage } from './compiler-image.ts';
import { DOCKER_PROBE_TIMEOUT_MS, pullDockerImage, runDockerContainer } from './docker/client.ts';
import {
  buildEmulationAvx2Error,
  COMPILER_IMAGE_TEXT,
  dockerTaskOutcomeToError,
  findIllegalInstructionError,
} from './docker/faults.ts';
import { isolatedDockerReach } from './docker/run.ts';
import { loadDockerImageState, toDockerCall } from './docker/start.ts';

export type FetchedImage = {
  // With its digest, as Docker takes it.
  reference: string;
  // false when the machine held it already.
  isPulled: boolean;
};

// In the glibc of the pinned image, feature group 1 is CPUID leaf 7 and register 1 is EBX.
// Its bit 5 is AVX2. Take the active features, since the CPU can advertise more than the OS enables.
const activeFeatures = /^x86\.cpu_features\.features\[0x1\]\.active\[0x1\]=0x([0-9a-f]{1,8})$/iu;
const AVX2_BIT = 0x20;

const checkEmulation = async (call: DockerCall, user: HostUser): Promise<BellError | null> =>
{
  let lacksAvx2 = false;
  const end = await runDockerContainer({
    ...call,
    run: {
      image: compilerImage.reference,
      imagePull: 'never',
      user: user,
      env: {},
      folderPath: '/',
      mounts: [],
      reach: isolatedDockerReach,
      command: ['/lib64/ld-linux-x86-64.so.2', '--list-diagnostics'],
    },
    timeout: { afterMs: DOCKER_PROBE_TIMEOUT_MS, graceMs: 1000 },
    onLine: (stream, line) =>
    {
      const flags = stream === 'stdout' ? activeFeatures.exec(line)?.[1] : undefined;

      if (flags !== undefined)
      {
        lacksAvx2 = (Number.parseInt(flags, 16) & AVX2_BIT) === 0;
      }
    },
  });

  if (!end.success)
  {
    return end.error;
  }

  const failure = findIllegalInstructionError({
    ...call,
    subject: 'the proof system',
    end: end.value,
    hasIllegalInstructionBelow: false,
  }) ?? dockerTaskOutcomeToError({
    ...call,
    task: 'emulation-check',
    dockerCommandName: 'run',
    outcome: end.value,
    errorLines: [],
  });

  // Where a later image reports its features differently, leave it to the run of the compiler.
  return failure ?? (lacksAvx2 ? buildEmulationAvx2Error(call) : null);
};

// Fetch needs the image even where the machine holds every archive. An ordinary run leaves the image
// to the compiler unless we can save a download by trying the emulation first.
export const prepareCompilerImage = async (params: {
  context: CommandContext;
  commandText: CompilerCommandText;
  folderPath: string;
  route: CompilerRoute;
  key: LockedArchives;
  purpose: 'run' | 'fetch';
}): Promise<BellResult<FetchedImage | null>> =>
{
  if (params.route.kind === 'native' || params.route.imagePull === 'never' || params.context.offline !== null)
  {
    return { success: true, value: null };
  }

  const needsCheck = params.context.host.arch !== 'x64' && !await params.context.compilers.has(params.key);

  if (!needsCheck && params.purpose === 'run')
  {
    return { success: true, value: null };
  }

  const image = compilerImage.reference;
  const imageState = await loadDockerImageState({ ...params, image: image });

  if (imageState.kind === 'unavailable')
  {
    return { success: false, error: imageState.error };
  }

  const call = toDockerCall(params);
  const isMissing = imageState.kind === 'missing';

  if (isMissing)
  {
    params.context.report({ kind: 'activity', label: `Pulling ${COMPILER_IMAGE_TEXT}`, progress: null });
    const pullError = await pullDockerImage({ ...call, image: image });

    if (pullError !== null)
    {
      return { success: false, error: pullError };
    }
  }

  if (needsCheck)
  {
    params.context.report({ kind: 'activity', label: 'Checking x86-64 emulation in Docker', progress: null });
    const fault = await checkEmulation(call, params.route.user);

    if (fault !== null)
    {
      return { success: false, error: fault };
    }
  }

  return { success: true, value: { reference: image, isPulled: isMissing } };
};
