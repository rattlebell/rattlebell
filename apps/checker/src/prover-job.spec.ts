import type { CheckAnswer } from '@rattlebell/contract/checks';

import { describe, expect, it } from 'vitest';

import type { ProverReport } from './prover-job.ts';

import { acceptedAnswer, specIntegrities } from './checked-packages.fixtures.ts';
import { parseProverReport } from './prover-job.ts';

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } };

const buildReportLine = (report: { answer: unknown; programs?: unknown; }): string =>
{
  return JSON.stringify({ programs: [], ...report });
};

const buildReportedPrograms = (...names: string[]): unknown[] =>
{
  return names.map((name) => ({ name: name, integrity: specIntegrities.compilerIntegrity }));
};

describe('parseProverReport', () =>
{
  it.each<CheckAnswer>([acceptedAnswer, timedOutAnswer])('reads the one line of an answer that is $state', (answer) =>
  {
    expect(parseProverReport([buildReportLine({ answer: answer })])).toEqual({ answer: answer, programs: [] });
  });

  it('reads the proved programs beside an accepted answer', () =>
  {
    const programs = buildReportedPrograms('2048', 'serve');

    expect(parseProverReport([buildReportLine({ answer: acceptedAnswer, programs: programs })])).toEqual({
      answer: acceptedAnswer,
      programs: programs,
    });
  });

  it('drops what a line says beside the answer, such as a provenance', () =>
  {
    const provenance = { bellVersion: '9.9.9' };
    const line = JSON.stringify({
      answer: { ...acceptedAnswer, provenance: provenance },
      programs: [],
      provenance: provenance,
    });

    expect(parseProverReport([line])).toEqual({ answer: acceptedAnswer, programs: [] });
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
  ])('answers no verdict for $title', (testCase) =>
  {
    const expected: ProverReport = {
      answer: {
        state: 'undecided',
        cause: { kind: 'no-verdict', message: `the prover process ${testCase.reason}` },
      },
      programs: [],
    };

    expect(parseProverReport(testCase.stdoutLines)).toEqual(expected);
  });
});
