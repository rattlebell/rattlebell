import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ProvedProgram } from '../proof-system.ts';
import type { SampleOutcome } from './sample-runs.fixtures.ts';

import { readFile } from 'node:fs/promises';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { describe, expect, it } from 'vitest';

import { createRunRecorder } from './recorded-runs.fixtures.ts';
import { runSample, sampleRuns } from './sample-runs.fixtures.ts';

// Holds the adapter, and each recorded output, against the release the recordings were made with. It takes minutes and
// 3.5 GB of toolchain, so it runs only where RATTLE_RELEASE_PATH names an unpacked release; CONTRIBUTING.md says how.
const releaseFolderPath = process.env['RATTLE_RELEASE_PATH'];
const pythonPath = process.env['RATTLE_PYTHON_PATH'] ?? '/usr/bin/python3';
const shouldRecord = process.env['RATTLE_RECORD_OUTPUT'] === '1';

const SAMPLE_RUN_TIMEOUT_MS = 10 * 60 * 1000;

const listProvedPrograms = (result: BellResult<SampleOutcome>): ProvedProgram[] =>
{
  return result.success && 'crates' in result.value ? result.value.programs : [];
};

const loadIntegrities = (programs: ProvedProgram[]): Promise<Integrity[]> =>
{
  return Promise.all(programs.map(async (program) => computeIntegrity(await readFile(program.filePath))));
};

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

      const programs = listProvedPrograms(result);

      expect(result).toEqual(expected);
      // The answer names the hash the tool recorded, which no replay can hold against a file.
      expect(await loadIntegrities(programs)).toEqual(programs.map((program) => program.integrity));

      if (shouldRecord)
      {
        await recorder.saveRun(sampleRun.recordingName);
      }
    });
  }
});
