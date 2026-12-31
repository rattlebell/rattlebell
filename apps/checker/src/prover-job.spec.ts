import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';

import { specIntegrities } from '@rattlebell/contract/listed-toolchains.fixtures';
import { buildNoVerdictAnswer } from '@rattlebell/contract/reported-text';
import { describe, expect, it } from 'vitest';

import type { ProverReport } from './prover-job.ts';

import { acceptedAnswer } from './checked-packages.fixtures.ts';
import { decideProverReport, parseProverReport } from './prover-job.ts';

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } };

const buildReportLine = (report: { answer: unknown; programs?: unknown; takenCrates?: unknown; }): string =>
{
  return JSON.stringify({ programs: [], takenCrates: [], ...report });
};

const buildReportedPrograms = (...names: string[]): unknown[] =>
{
  return names.map((name) => ({ name: name, integrity: specIntegrities.compilerIntegrity }));
};

describe('parseProverReport', () =>
{
  it.each<CheckAnswer>([acceptedAnswer, timedOutAnswer])('reads the one line of an answer that is $state', (answer) =>
  {
    expect(parseProverReport([buildReportLine({ answer: answer })])).toEqual({
      answer: answer,
      programs: [],
      takenCrates: [],
    });
  });

  it('reads the proved programs beside an accepted answer', () =>
  {
    const programs = buildReportedPrograms('2048', 'serve');

    expect(parseProverReport([buildReportLine({ answer: acceptedAnswer, programs: programs })])).toEqual({
      answer: acceptedAnswer,
      programs: programs,
      takenCrates: [],
    });
  });

  it('reads the taken crates with their versions', () =>
  {
    const takenCrates = [{ name: 'core_text', version: '2.0.1' }, { name: 'core_text___table', version: '2.0.1' }];

    expect(parseProverReport([buildReportLine({ answer: acceptedAnswer, takenCrates: takenCrates })])).toEqual({
      answer: acceptedAnswer,
      programs: [],
      takenCrates: takenCrates,
    });
  });

  it('drops what a line says beside the answer, such as a provenance', () =>
  {
    const provenance = { bellVersion: '9.9.9' };
    const line = JSON.stringify({
      answer: { ...acceptedAnswer, provenance: provenance },
      programs: [],
      takenCrates: [],
      provenance: provenance,
    });

    expect(parseProverReport([line])).toEqual({ answer: acceptedAnswer, programs: [], takenCrates: [] });
  });

  it.each([
    { title: 'more than the runner reads', stdoutLines: null, reason: 'printed more than the runner reads' },
    { title: 'nothing', stdoutLines: [], reason: 'printed 0 lines, not one' },
    {
      title: 'a line of a package beside the answer',
      stdoutLines: [buildReportLine({ answer: acceptedAnswer }), 'hello'],
      reason: 'printed 2 lines, not one',
    },
    { title: 'no JSON', stdoutLines: ['accepted'], reason: 'printed no answer' },
    { title: 'an answer alone', stdoutLines: [JSON.stringify(acceptedAnswer)], reason: 'printed no answer' },
    {
      title: 'no verdict with an empty reason',
      stdoutLines: [
        buildReportLine({ answer: { state: 'undecided', cause: { kind: 'no-verdict', message: '' } } }),
      ],
      reason: 'printed no answer',
    },
    {
      title: 'an answer the contract does not know',
      stdoutLines: [buildReportLine({ answer: { state: 'accepted', cause: { kind: 'trusted' } } })],
      reason: 'printed no answer',
    },
    {
      title: 'programs beside an answer that accepts nothing',
      stdoutLines: [buildReportLine({ answer: timedOutAnswer, programs: buildReportedPrograms('serve') })],
      reason: 'printed no answer',
    },
    {
      title: 'two programs of one name',
      stdoutLines: [buildReportLine({ answer: acceptedAnswer, programs: buildReportedPrograms('serve', 'serve') })],
      reason: 'printed no answer',
    },
    {
      title: 'a program whose name leads out of its folder',
      stdoutLines: [buildReportLine({ answer: acceptedAnswer, programs: buildReportedPrograms('../job.json') })],
      reason: 'printed no answer',
    },
    {
      title: 'more programs than a package has',
      stdoutLines: [buildReportLine({
        answer: acceptedAnswer,
        programs: buildReportedPrograms(...Array.from({ length: 33 }, (_, i) => `program_${i}`)),
      })],
      reason: 'printed no answer',
    },
    {
      title: 'two taken crates of one name',
      stdoutLines: [buildReportLine({
        answer: acceptedAnswer,
        takenCrates: [{ name: 'core_text', version: '2.0.1' }, { name: 'core_text', version: '2.0.2' }],
      })],
      reason: 'printed no answer',
    },
    {
      title: 'a taken crate whose name no crate has',
      stdoutLines: [
        buildReportLine({ answer: acceptedAnswer, takenCrates: [{ name: '../core_text', version: '2.0.1' }] }),
      ],
      reason: 'printed no answer',
    },
    {
      title: 'more taken crates than the runner reads',
      stdoutLines: [buildReportLine({
        answer: acceptedAnswer,
        takenCrates: Array.from({ length: 4097 }, (_, i) => ({ name: `core_text_${i}`, version: '2.0.1' })),
      })],
      reason: 'printed no answer',
    },
  ])('answers no verdict for $title', (testCase) =>
  {
    const expected: ProverReport = {
      answer: {
        state: 'undecided',
        cause: { kind: 'no-verdict', message: `the prover process ${testCase.reason}` },
      },
      programs: [],
      takenCrates: [],
    };

    expect(parseProverReport(testCase.stdoutLines)).toEqual(expected);
  });
});

describe('decideProverReport', () =>
{
  const succeeded: ChildProcessOutcome = { kind: 'exited', exitCode: 0 };
  const failed: ChildProcessOutcome = { kind: 'exited', exitCode: 1 };
  const timedOut: ChildProcessOutcome = { kind: 'timed-out', exitCode: null };

  it.each<{
    title: string;
    proverEnd: ChildProcessOutcome;
    processesEnd: ChildProcessOutcome;
    answer: CheckAnswer;
  }>([
    {
      title: 'the printed answer where both succeed',
      proverEnd: succeeded,
      processesEnd: succeeded,
      answer: acceptedAnswer,
    },
    {
      title: 'timed-out where the prover process timed out and the end succeeds',
      proverEnd: timedOut,
      processesEnd: succeeded,
      answer: timedOutAnswer,
    },
    {
      title: 'the fault of the prover process where the end succeeds',
      proverEnd: failed,
      processesEnd: succeeded,
      answer: buildNoVerdictAnswer('the prover process exited with the code 1'),
    },
    {
      title: 'the fault of the end where the prover process succeeds',
      proverEnd: succeeded,
      processesEnd: timedOut,
      answer: buildNoVerdictAnswer('the end of the processes of the checker user was stopped by its timeout'),
    },
    {
      title: 'the fault of the end alone where the prover process timed out',
      proverEnd: timedOut,
      processesEnd: failed,
      answer: buildNoVerdictAnswer('the end of the processes of the checker user exited with the code 1'),
    },
    {
      title: 'both faults, that of the prover process first, where both fail',
      proverEnd: failed,
      processesEnd: failed,
      answer: buildNoVerdictAnswer(
        'the prover process exited with the code 1, and the end of the processes of the checker user exited with the code 1',
      ),
    },
  ])('answers $title', (testCase) =>
  {
    const report = decideProverReport({
      proverEnd: testCase.proverEnd,
      stdoutLines: [buildReportLine({ answer: acceptedAnswer })],
      processesEnd: testCase.processesEnd,
      timeoutSeconds: 3600,
    });

    expect(report).toEqual({ answer: testCase.answer, programs: [], takenCrates: [] });
  });
});
