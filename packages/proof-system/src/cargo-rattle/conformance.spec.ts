import type { BellResult } from '@rattlebell/contract/errors';
import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ProvedProgram } from '../proof-system.ts';
import type { SampleOutcome } from './sample-runs.fixtures.ts';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { createCargoRattle, startNativeTool } from '../cargo-rattle.ts';
import { createRunRecorder } from './recorded-runs.fixtures.ts';
import { buildSampleToolchain, runSample, sampleRuns } from './sample-runs.fixtures.ts';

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

  it('formats sources with both formatters and the operators of the proof kit', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const reportedLines: [string, boolean][] = [];
    const cargoRattle = createCargoRattle({
      pythonPath: pythonPath,
      pathVariable: join(folderPath, 'no-programs'),
      startTool: startNativeTool,
    });
    const sources: [SourceLanguage, string][] = [
      ['antt', 'from RattleGenerated.Prelude use ◌++◌\n\nx   : A\nx = a  ++ b\n'],
      ['rattle', '// a\r\nfn main( ){}\r\n'],
      ['rattle', 'fn main() {\n'],
      ['antt', 'x : A\r\n'],
      ['antt', 'from Nowhere.Operators use ◌++◌\n\nx : A\nx = a ++ b\n'],
      ['rattle', ''],
    ];

    const result = await cargoRattle.formatSources({
      toolchain: buildSampleToolchain(releaseFolderPath ?? ''),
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
      { kind: 'unsupported', message: expect.stringContaining('Nowhere.Operators') as unknown },
      '',
    ]);
    expect(reportedLines.map(([, isRoutine]) => isRoutine)).toEqual([true, true, true]);
  });
});
