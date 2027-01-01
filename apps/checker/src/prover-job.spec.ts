import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';

import { specIntegrities } from '@rattlebell/contract/listed-toolchains.fixtures';
import { buildNoVerdictAnswer } from '@rattlebell/contract/reported-text';
import { describe, expect, it } from 'vitest';

import type { ConfinedRunFault, ProverReport } from './prover-job.ts';

import { acceptedAnswer, discardedAnswer, refusedAnswer } from './checked-packages.fixtures.ts';
import { decideBuiltCratesReport, decideProverReport, parseCrateList, readCrateListLine } from './prover-job.ts';

const succeeded: ChildProcessOutcome = { kind: 'exited', exitCode: 0 };
const failed: ChildProcessOutcome = { kind: 'exited', exitCode: 1 };
const timedOut: ChildProcessOutcome = { kind: 'timed-out', exitCode: null };

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } };

// Of a prover process that ended well.
const readPrintedReport = (stdoutLines: string[] | null): ProverReport =>
{
  return decideProverReport({ end: succeeded, stdoutLines: stdoutLines, processesEnd: succeeded }, 3600);
};

const buildReportLine = (report: { answer: unknown; programs?: unknown; isBuiltCrateMismatch?: unknown; }): string =>
{
  return JSON.stringify({ programs: [], isBuiltCrateMismatch: false, ...report });
};

const buildReportedPrograms = (...names: string[]): unknown[] =>
{
  return names.map((name) => ({ name: name, integrity: specIntegrities.compilerIntegrity }));
};

describe('decideProverReport', () =>
{
  it.each<CheckAnswer>([acceptedAnswer, timedOutAnswer])('reads the one line of an answer that is $state', (answer) =>
  {
    expect(readPrintedReport([buildReportLine({ answer: answer })])).toEqual({
      answer: answer,
      programs: [],
      isBuiltCrateMismatch: false,
    });
  });

  it('reads the proved programs beside an accepted answer', () =>
  {
    const programs = buildReportedPrograms('2048', 'serve');

    expect(readPrintedReport([buildReportLine({ answer: acceptedAnswer, programs: programs })])).toEqual({
      answer: acceptedAnswer,
      programs: programs,
      isBuiltCrateMismatch: false,
    });
  });

  it('reads that a built crate was another one', () =>
  {
    const answer = buildNoVerdictAnswer('core_text.rti has another hash');

    expect(readPrintedReport([buildReportLine({ answer: answer, isBuiltCrateMismatch: true })])).toEqual({
      answer: answer,
      programs: [],
      isBuiltCrateMismatch: true,
    });
  });

  it('drops what a line says beside the answer, such as a provenance', () =>
  {
    const provenance = { bellVersion: '9.9.9' };
    const line = JSON.stringify({
      answer: { ...acceptedAnswer, provenance: provenance },
      programs: [],
      isBuiltCrateMismatch: false,
      provenance: provenance,
    });

    expect(readPrintedReport([line])).toEqual({ answer: acceptedAnswer, programs: [], isBuiltCrateMismatch: false });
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
      title: 'an answer that says nothing of the built crates',
      stdoutLines: [JSON.stringify({ answer: acceptedAnswer, programs: [] })],
      reason: 'printed no answer',
    },
    {
      title: 'a text in the place of whether a built crate was another one',
      stdoutLines: [
        buildReportLine({ answer: buildNoVerdictAnswer('a fault'), isBuiltCrateMismatch: 'core_text.rti' }),
      ],
      reason: 'printed no answer',
    },
    {
      title: 'another built crate beside an accepted answer',
      stdoutLines: [buildReportLine({ answer: acceptedAnswer, isBuiltCrateMismatch: true })],
      reason: 'printed no answer',
    },
    {
      title: 'another built crate beside a refused answer',
      stdoutLines: [buildReportLine({ answer: refusedAnswer, isBuiltCrateMismatch: true })],
      reason: 'printed no answer',
    },
    {
      title: 'another built crate beside an answer that timed out',
      stdoutLines: [buildReportLine({ answer: timedOutAnswer, isBuiltCrateMismatch: true })],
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
      isBuiltCrateMismatch: false,
    };

    expect(readPrintedReport(testCase.stdoutLines)).toEqual(expected);
  });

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
      end: testCase.proverEnd,
      stdoutLines: [buildReportLine({ answer: acceptedAnswer })],
      processesEnd: testCase.processesEnd,
    }, 3600);

    expect(report).toEqual({ answer: testCase.answer, programs: [], isBuiltCrateMismatch: false });
  });
});

describe('decideBuiltCratesReport', () =>
{
  it('lets an accepted answer and its programs stand', () =>
  {
    const report = readPrintedReport([
      buildReportLine({ answer: acceptedAnswer, programs: buildReportedPrograms('serve') }),
    ]);

    expect(decideBuiltCratesReport(report)).toEqual(report);
  });

  it.each<{ title: string; report: Parameters<typeof buildReportLine>[0]; }>([
    {
      title: 'refused',
      report: {
        answer: { state: 'refused', cause: { kind: 'source-rejected', message: 'no such name', place: null } },
      },
    },
    { title: 'timed-out', report: { answer: timedOutAnswer } },
    { title: 'without a verdict', report: { answer: buildNoVerdictAnswer('the disk is full') } },
    {
      title: 'without a verdict for a built crate that was another one',
      report: { answer: buildNoVerdictAnswer('core_text.rti has another hash'), isBuiltCrateMismatch: true },
    },
  ])('says one fixed text of an answer that is $title', ({ report }) =>
  {
    expect(decideBuiltCratesReport(readPrintedReport([buildReportLine(report)]))).toEqual({
      answer: discardedAnswer,
      programs: [],
      isBuiltCrateMismatch: false,
    });
  });
});

describe('readCrateListLine', () =>
{
  it('answers the one line of a command that ended with all its processes', () =>
  {
    expect(readCrateListLine({ end: succeeded, stdoutLines: ['a line'], processesEnd: succeeded })).toEqual({
      success: true,
      value: 'a line',
    });
  });

  it.each<{ end: ChildProcessOutcome; processesEnd: ChildProcessOutcome; error: ConfinedRunFault; }>([
    {
      end: failed,
      processesEnd: succeeded,
      error: { kind: 'failed', reason: 'the process of the crate list exited with the code 1' },
    },
    {
      end: timedOut,
      processesEnd: succeeded,
      error: { kind: 'timed-out', reason: 'the process of the crate list was stopped by its timeout' },
    },
    {
      end: succeeded,
      processesEnd: failed,
      error: {
        kind: 'processes-live-on',
        reason: 'the end of the processes of the checker user exited with the code 1',
      },
    },
    {
      end: failed,
      processesEnd: timedOut,
      error: {
        kind: 'processes-live-on',
        reason:
          'the process of the crate list exited with the code 1, and the end of the processes of the checker user was stopped by its timeout',
      },
    },
  ])('answers $error.kind for the ends $end and $processesEnd', ({ end, processesEnd, error }) =>
  {
    expect(readCrateListLine({ end: end, stdoutLines: ['a line'], processesEnd: processesEnd })).toEqual({
      success: false,
      error: error,
    });
  });
});

describe('parseCrateList', () =>
{
  const crates = [{ name: 'core_text', dependencyNames: [] }];
  const noCrateList = { success: false, error: 'the process of the crate list printed no crate list' };

  it('reads the names and the crates of the packages, and drops what else stands there', () =>
  {
    const line = JSON.stringify({
      packages: [{ name: 'core_text', crates: crates, version: '9.9.9', integrity: 'sha256-x' }],
      provenance: {},
    });

    expect(parseCrateList(line)).toEqual({
      success: true,
      value: { packages: [{ name: 'core_text', crates: crates }] },
    });
  });

  // An entry names at most 4000 packages below its own.
  it('reads 4001 packages and no more', () =>
  {
    const packages = Array.from({ length: 4001 }, (_, i) => ({ name: `package_${i}`, crates: [] }));

    expect(parseCrateList(JSON.stringify({ packages: packages })).success).toBe(true);
    expect(parseCrateList(JSON.stringify({ packages: [...packages, { name: 'one_more', crates: [] }] })).success)
      .toBe(false);
  });

  it.each([
    { title: 'no JSON', line: 'crates' },
    { title: 'a report of the prover process', line: buildReportLine({ answer: acceptedAnswer }) },
    { title: 'a package without crates', line: JSON.stringify({ packages: [{ name: 'core_text' }] }) },
    {
      title: 'a name that is none of a crate',
      line: JSON.stringify({ packages: [{ name: 'core_text', crates: [{ name: '../x', dependencyNames: [] }] }] }),
    },
  ])('refuses $title', ({ line }) =>
  {
    expect(parseCrateList(line)).toEqual(noCrateList);
  });

  it('stops at the first fault of a line that holds millions, well within the timeout of a test', () =>
  {
    const crate = { name: '', dependencyNames: Array<number>(20).fill(0) };
    const faultyPackage = { name: '', crates: Array<typeof crate>(33).fill(crate) };
    const packages = Array<typeof faultyPackage>(4001).fill(faultyPackage);

    expect(parseCrateList(JSON.stringify({ packages: packages }))).toEqual(noCrateList);
  });
});
