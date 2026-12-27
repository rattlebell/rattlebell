import type { SamplePackage } from './cargo-rattle/sample-packages.fixtures.ts';
import type { SampleRun } from './cargo-rattle/sample-runs.fixtures.ts';
import type { StartTool } from './cargo-rattle/tool-run.ts';
import type { InstalledProofToolchain } from './proof-system.ts';

import { replayRecordedRun } from './cargo-rattle/recorded-runs.fixtures.ts';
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

const isAcceptedProof = (sampleRun: SampleRun): boolean =>
{
  // The answers name no path of the work folder.
  const expected = sampleRun.buildExpected('/work');

  return expected.success
    && 'crates' in expected.value
    && expected.value.crates.every((crate) => crate.answer.state === 'accepted');
};

export const createAcceptedRuns = async (): Promise<AcceptedRun[]> =>
{
  const toolchain = buildSampleToolchain(await createReleaseFolder());
  const acceptedRuns: AcceptedRun[] = [];

  for (const sampleRun of sampleRuns.filter(isAcceptedProof))
  {
    const replayed = await replayRecordedRun(sampleRun.recordingName);

    acceptedRuns.push({
      title: sampleRun.title,
      packages: sampleRun.packages,
      toolchain: toolchain,
      startTool: replayed.startTool,
    });
  }

  return acceptedRuns;
};
