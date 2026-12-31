import type { BellResult } from '@rattlebell/contract/errors';
import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Integrity } from '@rattlebell/contract/versions';

import type { InstalledProofToolchain, ProvedProgram } from '../proof-system.ts';
import type { RecordedVersion } from './recorded-runs.fixtures.ts';
import type { SampleOutcome } from './sample-runs.fixtures.ts';

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { beforeAll, describe, expect, it } from 'vitest';

import { createCargoRattle, getMadeCratesFolderPath, startNativeTool } from '../cargo-rattle.ts';
import { listPackageCrates } from '../proof-project.ts';
import { loadReleaseToolchain, releaseFolderPath, releasePythonPath } from '../release.fixtures.ts';
import { listBuiltFileNames } from './built-crates.ts';
import { contractsSamples, expectRecordedDocument } from './contracts-samples.fixtures.ts';
import { createRunRecorder, replayRecordedRun } from './recorded-runs.fixtures.ts';
import { greetingPackage, shoutWithInternalCratesPackage } from './sample-packages.fixtures.ts';
import {
  buildSpecHost,
  createSampleProofSystem,
  createSampleRun,
  isSampleRunOfVersion,
  RUN_TIMEOUT_SECONDS,
  runSample,
  sampleRuns,
} from './sample-runs.fixtures.ts';

// Holds the adapter, and each recorded output, against a release the recordings were made with.
const shouldRecord = process.env['RATTLE_RECORD_OUTPUT'] === '1';

const SAMPLE_RUN_TIMEOUT_MS = 10 * 60 * 1000;

const listProvedPrograms = (result: BellResult<SampleOutcome>): ProvedProgram[] =>
{
  return result.success && 'crates' in result.value && 'programs' in result.value ? result.value.programs : [];
};

const loadIntegrities = (programs: ProvedProgram[]): Promise<Integrity[]> =>
{
  return Promise.all(programs.map(async (program) => computeIntegrity(await readFile(program.filePath))));
};

describe.runIf(releaseFolderPath !== undefined)('createCargoRattle with a release', () =>
{
  let version: RecordedVersion;
  let toolchain: InstalledProofToolchain;

  beforeAll(async () =>
  {
    ({ version, toolchain } = await loadReleaseToolchain());
  });

  for (const sampleRun of sampleRuns)
  {
    it(sampleRun.title, { timeout: SAMPLE_RUN_TIMEOUT_MS }, async (context) =>
    {
      context.skip(!isSampleRunOfVersion(sampleRun, version), 'The tool of the release has no such command.');

      const recorder = createRunRecorder();
      const { result, expected } = await runSample({
        sampleRun: sampleRun,
        toolchain: toolchain,
        pythonPath: releasePythonPath,
        tool: recorder,
      });

      const programs = listProvedPrograms(result);

      expect(result).toEqual(expected);
      // The answer names the hash the tool recorded, which no replay can hold against a file.
      expect(await loadIntegrities(programs)).toEqual(programs.map((program) => program.integrity));

      if (shouldRecord)
      {
        await recorder.saveRun(sampleRun.recordingName, version);
      }

      // Every run of one release over the same sources makes the same programs.
      const recorded = await replayRecordedRun(sampleRun.recordingName, version);

      expect(recorder.getProgramIntegrities()).toEqual(recorded.getProgramIntegrities());
    });
  }

  for (const sample of contractsSamples)
  {
    it(sample.title, { timeout: SAMPLE_RUN_TIMEOUT_MS }, async () =>
    {
      const recorder = createRunRecorder();

      await expectRecordedDocument({
        sample: sample,
        toolchain: toolchain,
        pythonPath: releasePythonPath,
        startTool: recorder.startTool,
      });

      if (shouldRecord)
      {
        await recorder.saveRun(sample.recordingName, version);
      }
    });
  }

  it('leaves the required artifacts of every library crate', { timeout: SAMPLE_RUN_TIMEOUT_MS }, async () =>
  {
    const run = await createSampleRun({
      packages: [greetingPackage, shoutWithInternalCratesPackage],
      toolchain: toolchain,
      buildMode: 'development',
      timeoutSeconds: RUN_TIMEOUT_SECONDS,
    });
    const proofSystem = createSampleProofSystem({
      workFolderPath: run.workFolderPath,
      pythonPath: releasePythonPath,
      startTool: startNativeTool,
    });

    await proofSystem.proveProject(run);

    const crateNames = run.project.crates.flatMap(listPackageCrates).map((crate) => crate.name);
    const missingFilePaths: string[] = [];

    for (const crateName of crateNames)
    {
      const fileNames = await readdir(join(getMadeCratesFolderPath(run.workFolderPath), crateName));

      missingFilePaths.push(...listBuiltFileNames(crateName).filter((fileName) => !fileNames.includes(fileName)));
    }

    expect(crateNames).toHaveLength(5);
    expect(missingFilePaths).toEqual([]);
  });

  it('formats sources with both formatters and the operators of the proof kit', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const reportedLines: [string, boolean][] = [];
    const cargoRattle = createCargoRattle(buildSpecHost({
      pythonPath: releasePythonPath,
      pathVariable: join(folderPath, 'no-programs'),
      startTool: startNativeTool,
    }));
    const sources: [SourceLanguage, string][] = [
      ['antt', 'from RattleGenerated.Prelude use ◌++◌\n\nx   : A\nx = a  ++ b\n'],
      ['rattle', '// a\r\nfn main( ){}\r\n'],
      ['rattle', 'fn main() {\n'],
      ['antt', 'x : A\r\n'],
      ['antt', 'from Nowhere.Operators use ◌++◌\n\nx : A\nx = a ++ b\n'],
      ['rattle', ''],
    ];

    const result = await cargoRattle.formatSources({
      toolchain: toolchain,
      workFolderPath: join(folderPath, 'work'),
      reportLine: (line, isRoutine) =>
      {
        reportedLines.push([line, isRoutine]);
      },
      sources: sources.map(([language, text]) => ({ language: language, content: new TextEncoder().encode(text) })),
    });
    const answers = result.success
      ? result.value.map((answer) =>
      {
        return answer.kind === 'formatted' ? new TextDecoder().decode(answer.content) : answer;
      })
      : result;

    expect(answers).toEqual([
      'from RattleGenerated.Prelude use ◌++◌\n\nx : A\nx = a ++ b\n',
      '// a\r\nfn main() {}\r\n',
      { kind: 'rejected', message: 'syntax error (UnclosedBrace)', place: { line: 1, column: 1 } },
      {
        kind: 'rejected',
        message: 'Parse: carriage return (U+000D): use LF line endings',
        place: { line: 1, column: 6 },
      },
      {
        kind: 'unsupported',
        message:
          'the formatter breaks lines by the fixities of operators, and it cannot read Nowhere.Operators.◌++◌, which line 1 uses',
      },
      '',
    ]);
    expect(reportedLines.map(([, isRoutine]) => isRoutine)).toEqual([true, true, true]);
  });
});
