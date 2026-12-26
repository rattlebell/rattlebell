import { describe, expect, it } from 'vitest';

import { createRunRecorder } from './recorded-runs.fixtures.ts';
import { runSample, sampleRuns } from './sample-runs.fixtures.ts';

// Holds the adapter, and each recorded output, against the release the recordings were made with. It takes minutes and
// 3.5 GB of toolchain, so it runs only where RATTLE_RELEASE_PATH names the folder of the unpacked release:
//
// RATTLE_RELEASE_PATH=<folder> pnpm --filter @rattlebell/proof-system exec vitest run src/cargo-rattle/conformance.spec.ts
//
// RATTLE_PYTHON_PATH names a Python 3.11 or later other than /usr/bin/python3. With RATTLE_RECORD_OUTPUT=1 each run that
// passes takes the place of its recording.
const releaseFolderPath = process.env['RATTLE_RELEASE_PATH'];
const pythonPath = process.env['RATTLE_PYTHON_PATH'] ?? '/usr/bin/python3';
const shouldRecord = process.env['RATTLE_RECORD_OUTPUT'] === '1';

const SAMPLE_RUN_TIMEOUT_MS = 10 * 60 * 1000;

describe.runIf(releaseFolderPath !== undefined)('createCargoRattle with a release', () =>
{
  for (const sampleRun of sampleRuns)
  {
    it(sampleRun.title, { timeout: SAMPLE_RUN_TIMEOUT_MS }, async () =>
    {
      const recorder = createRunRecorder();
      const { result, expected } = await runSample({
        sampleRun: sampleRun,
        releaseFolderPath: releaseFolderPath ?? '',
        pythonPath: pythonPath,
        startTool: recorder.startTool,
      });

      expect(result).toEqual(expected);

      if (shouldRecord)
      {
        await recorder.saveRun(sampleRun.recordingName);
      }
    });
  }
});
