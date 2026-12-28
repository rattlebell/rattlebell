import type { SamplePackage } from './cargo-rattle/sample-packages.fixtures.ts';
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

export const createAcceptedRuns = async (): Promise<AcceptedRun[]> =>
{
  const toolchain = buildSampleToolchain(await createReleaseFolder());
  const acceptedRuns: AcceptedRun[] = [];

  for (const sampleRun of sampleRuns)
  {
    const replayed = await replayRecordedRun(sampleRun.recordingName);

    // The tool records programs only for a proof it accepts, so a run holding hashes accepts its packages.
    if (Object.keys(replayed.getProgramIntegrities()).length > 0)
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
