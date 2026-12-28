import type { BellResult } from '@rattlebell/contract/errors';

import type { SamplePackage } from './cargo-rattle/sample-packages.fixtures.ts';
import type { SampleOutcome } from './cargo-rattle/sample-runs.fixtures.ts';
import type { StartTool } from './cargo-rattle/tool-run.ts';
import type { InstalledProofToolchain } from './proof-system.ts';

import { NEWEST_RECORDED_VERSION, replayRecordedRun } from './cargo-rattle/recorded-runs.fixtures.ts';
import { buildSampleToolchain, createReleaseFolder, sampleRuns } from './cargo-rattle/sample-runs.fixtures.ts';

// A proof that accepts each of its packages, with the output of the tool in place of a release.
export type AcceptedRun = {
  title: string;
  // The root last.
  packages: SamplePackage[];
  toolchain: InstalledProofToolchain;
  // Answers the starts of one proof.
  startTool: StartTool;
};

const isAcceptedProof = (result: BellResult<SampleOutcome>): boolean =>
{
  return result.success
    && 'crates' in result.value
    && result.value.crates.every((crate) => crate.answer.state === 'accepted');
};

export const createAcceptedRuns = async (): Promise<AcceptedRun[]> =>
{
  const toolchain = buildSampleToolchain(NEWEST_RECORDED_VERSION, await createReleaseFolder());
  const acceptedRuns: AcceptedRun[] = [];

  for (const sampleRun of sampleRuns)
  {
    const replayed = await replayRecordedRun(NEWEST_RECORDED_VERSION, sampleRun.recordingName);

    // The answers name no path of the work folder.
    if (isAcceptedProof(sampleRun.buildExpected('/work', replayed.getProgramIntegrities())))
    {
      acceptedRuns.push({
        title: sampleRun.title,
        packages: sampleRun.packages,
        toolchain: toolchain,
        startTool: replayed.startTool,
      });
    }
  }

  return acceptedRuns;
};
