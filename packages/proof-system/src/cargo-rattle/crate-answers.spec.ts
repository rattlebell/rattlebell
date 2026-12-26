import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';

import type { CrateAnswer } from '../proof-system.ts';
import type { CheckReport } from './check-report.ts';
import type { ProveRun } from './crate-answers.ts';
import type { CrateFindings, ProveEnd } from './prove-report.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { findUnsupportedCrateAnswers, readCrateAnswers } from './crate-answers.ts';
import { RECORDED_COMPILER_INTEGRITY } from './sample-runs.fixtures.ts';
import { buildSpecCrate, specProject } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const middleName = packageNameSchema.parse('acme__middle');
const topName = packageNameSchema.parse('acme__top');

const provedEnd: ProveEnd = {
  verdict: 'proved',
  exitStatus: 0,
  message: null,
  goalLineCount: 0,
  errorLineCount: 0,
  assumedFunctionNames: [],
  mayLackAssumed: false,
  aloneCrateNames: [],
};

const noFindings: CrateFindings = {
  rejection: null,
  lacksIncludedFile: false,
  compilerFault: null,
  goals: [],
  goalCount: 0,
  foreignFunctionNames: [],
};

const buildSpecRecord = (crateNames: string[], programName = 'proof_root'): ProveRun['record'] =>
{
  return {
    success: true,
    value: {
      compilerDigest: integrityToHexDigest(RECORDED_COMPILER_INTEGRITY),
      programs: [{ name: programName, crateNames: crateNames }],
    },
  };
};

const wholeRecord = buildSpecRecord(['acme__base', 'acme__middle', 'acme__top', 'proof_root']);

const buildSpecRun = (params: {
  processEnd?: ChildProcessEnd;
  end?: Partial<ProveEnd> | null;
  findings?: Record<string, Partial<CrateFindings>>;
  checkReport?: CheckReport;
  record?: ProveRun['record'];
  unreadableCause?: string;
}): ProveRun =>
{
  const end = params.end === null ? null : { ...provedEnd, ...params.end };
  const foundCrates = Object.entries(params.findings ?? {}).map(([name, findings]) =>
  {
    return [packageNameSchema.parse(name), { ...noFindings, ...findings }] as const;
  });

  return {
    toolProject: buildToolProject(specProject),
    end: params.processEnd ?? { kind: 'exited', exitCode: end?.exitStatus ?? 0 },
    timeoutSeconds: 60,
    report: {
      findings: {
        crates: new Map(foundCrates),
        goalLineCount: 0,
        errorLineCount: 0,
      },
      end: end,
      unreadableCause: params.unreadableCause ?? null,
    },
    checkReport: params.checkReport ?? null,
    record: params.record ?? wholeRecord,
    lastErrorLine: 'the last line',
  };
};

const getAnswers = (result: Result<CrateAnswer[], string>): CheckAnswer[] =>
{
  if (!result.success)
  {
    throw new Error(`No answer: ${result.error}`);
  }

  return result.value.map((crate) => crate.answer);
};

const readSpecAnswers = (run: ProveRun): CheckAnswer[] =>
{
  return getAnswers(readCrateAnswers(run, RECORDED_COMPILER_INTEGRITY));
};

const refusedEnd: Partial<ProveEnd> = { verdict: 'refused', exitStatus: 101 };

describe('readCrateAnswers', () =>
{
  it('names an assumed function for its crate and those above it, and one of the library of the compiler for each', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: { assumedFunctionNames: ['acme__middle::getpid', 'std::exit'] },
    }));

    expect(answers.map((answer) => answer.state === 'accepted' ? answer.cause.assumed.functionNames : null)).toEqual([
      ['std::exit'],
      ['acme__middle::getpid', 'std::exit'],
      ['acme__middle::getpid', 'std::exit'],
    ]);
  });

  it('says that the list of assumed functions may lack some where the tool says so', () =>
  {
    const [answer] = readSpecAnswers(buildSpecRun({ end: { mayLackAssumed: true } }));

    expect(answer).toMatchObject({ cause: { assumed: { functionNames: [], isComplete: false } } });
  });

  it.each<{ title: string; run: Parameters<typeof buildSpecRun>[0]; message: string; }>([
    {
      title: 'the output cannot be read',
      run: { unreadableCause: 'a line of it has the version 2' },
      message: 'the output of cargo-rattle cannot be read: a line of it has the version 2',
    },
    {
      title: 'the output ends without its last line',
      run: { end: null },
      message: 'cargo-rattle exited with the code 0 without a verdict: the last line',
    },
    {
      title: 'the tool exits with another code than it names',
      run: { processEnd: { kind: 'exited', exitCode: 1 } },
      message: 'cargo-rattle exited with the code 1, but its output names the code 0',
    },
    {
      title: 'a signal ended the tool after its last line',
      run: { processEnd: { kind: 'killed', signal: 'SIGKILL' } },
      message: 'cargo-rattle was killed by the signal SIGKILL, but its output names the code 0',
    },
    {
      title: 'the output lacks a goal the last line counts',
      run: { end: { ...refusedEnd, goalLineCount: 1 } },
      message: 'the output of cargo-rattle lacks some of the goals or errors it counts',
    },
    {
      title: 'the verdict is one it does not know',
      run: { end: { verdict: 'admitted' } },
      message: 'cargo-rattle exited with the code 0 with the verdict admitted: the last line',
    },
    {
      title: 'the tool failed',
      run: { end: { verdict: 'failed', exitStatus: 1, message: 'the crate names itself' } },
      message: 'cargo-rattle exited with the code 1 with the verdict failed: the crate names itself',
    },
    {
      title: 'the compiler met a limit of its own, though the verdict is refused',
      run: { end: { verdict: 'refused', exitStatus: 3 }, findings: { acme__base: {} } },
      message: 'cargo-rattle exited with the code 3 with the verdict refused: the last line',
    },
    {
      title: 'the tool refuses and names nothing it holds against a crate',
      run: { end: refusedEnd },
      message: 'cargo-rattle exited with the code 101 with the verdict refused: the last line',
    },
    {
      title: 'the tool says proved beside an open goal',
      run: { findings: { acme__base: { goalCount: 1 } } },
      message: 'cargo-rattle says proved, but not without a goal or an error',
    },
    {
      title: 'the tool proved a library as a part of no program',
      run: { end: { aloneCrateNames: ['acme__top'] } },
      message: 'cargo-rattle proved acme__top alone, not as a part of the program proof_root',
    },
    {
      title: 'the record of the proof cannot be read',
      run: { record: { success: false, error: 'the record of the proof has a form that is not known' } },
      message: 'cargo-rattle says proved, but the record of the proof has a form that is not known',
    },
    {
      title: 'the record of the proof is of another program',
      run: { record: buildSpecRecord(['acme__base', 'acme__middle', 'acme__top', 'proof_root'], 'acme__top') },
      message: 'cargo-rattle says proved, but the record of the proof is not of the one program proof_root',
    },
    {
      title: 'the record of the proof lacks a crate',
      run: { record: buildSpecRecord(['acme__base', 'acme__top', 'proof_root']) },
      message: 'cargo-rattle says proved, but the record of the proof lacks acme__middle',
    },
    {
      title: 'the record of the proof holds a crate of no package',
      run: { record: buildSpecRecord(['acme__base', 'acme__middle', 'acme__top', 'proof_root', 'other']) },
      message: 'cargo-rattle says proved, but the record of the proof holds other, none of the project',
    },
  ])('leaves each crate undecided where $title', (testCase) =>
  {
    const answer: CheckAnswer = { state: 'undecided', cause: { kind: 'no-verdict', message: testCase.message } };

    expect(readSpecAnswers(buildSpecRun(testCase.run))).toEqual([answer, answer, answer]);
  });

  it('names the bound of the tool where a step of it ran out of time', () =>
  {
    const [answer] = readSpecAnswers(buildSpecRun({ end: { verdict: 'timed_out', exitStatus: 1 } }));

    expect(answer).toEqual({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } });
  });

  it('takes a rejection before the open goals of a crate, and those before its foreign functions', () =>
  {
    const goals: CrateFindings['goals'] = [{
      place: { path: 'src/lib.rt', line: 4, column: 5 },
      functionName: 'volume',
      message: 'returns : ⟦result ≡ 2⟧',
    }];
    const answers = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: {
        acme__base: {
          rejection: { message: 'nothing named `missing` is in scope', place: null },
          goals: goals,
          goalCount: 1,
          foreignFunctionNames: ['acme__base::getpid'],
        },
        acme__middle: { goals: goals, goalCount: 3, foreignFunctionNames: ['acme__middle::getpid'] },
        acme__top: { foreignFunctionNames: ['acme__top::getpid', 'acme__top::getpid'] },
      },
    }));

    expect(answers).toEqual([
      {
        state: 'refused',
        cause: { kind: 'source-rejected', message: 'nothing named `missing` is in scope', place: null },
      },
      { state: 'refused', cause: { kind: 'goals-unproved', goals: goals, goalCount: 3 } },
      { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: ['acme__top::getpid'] } },
    ]);
  });

  it.each<{ title: string; checkReport: CheckReport; answer: CheckAnswer; }>([
    {
      title: 'cannot check a crate whose included file check reads',
      checkReport: { findings: { errors: [] }, end: { verdict: 'checks' }, unreadableCause: null },
      answer: { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['include'] } },
    },
    {
      title: 'refuses a crate check refuses too, for what check says',
      checkReport: {
        findings: {
          errors: [
            { crateName: topName, message: 'an error of a crate above', place: null },
            { crateName: middleName, message: 'no such file', place: { path: 'src/lib.rt', line: 7, column: 5 } },
          ],
        },
        end: { verdict: 'refused' },
        unreadableCause: null,
      },
      answer: {
        state: 'refused',
        cause: {
          kind: 'source-rejected',
          message: 'no such file',
          place: { path: 'src/lib.rt', line: 7, column: 5 },
        },
      },
    },
    {
      title: 'leaves a crate undecided where check ends without a verdict',
      checkReport: { findings: { errors: [] }, end: null, unreadableCause: null },
      answer: {
        state: 'undecided',
        cause: {
          kind: 'no-verdict',
          message: 'cargo-rattle did not say whether the compiler takes the files the code includes',
        },
      },
    },
    {
      title: 'leaves a crate undecided where the output of check cannot be read',
      checkReport: { findings: { errors: [] }, end: null, unreadableCause: 'a line of it has the version 2' },
      answer: {
        state: 'undecided',
        cause: {
          kind: 'no-verdict',
          message: 'the output of cargo-rattle cannot be read: a line of it has the version 2',
        },
      },
    },
  ])('$title', (testCase) =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: { acme__middle: { lacksIncludedFile: true } },
      checkReport: testCase.checkReport,
    }));

    expect(answers[1]).toEqual(testCase.answer);
  });

  it('leaves a crate undecided the compiler failed on for a bug of its own, and those above it', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: { acme__middle: { compilerFault: 'compiler bug: no such block' } },
    }));

    expect(answers.map((answer) => answer.state)).toEqual(['undecided', 'undecided', 'undecided']);
    expect(answers[1]).toMatchObject({ cause: { message: 'compiler bug: no such block' } });
  });

  it('names the crate that failed itself for each crate above it, however far', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: { acme__base: { rejection: { message: 'it does not parse', place: null } } },
    }));

    const inherited: CheckAnswer = {
      state: 'refused',
      cause: {
        kind: 'dependency-refused',
        name: packageNameSchema.parse('acme__base'),
        version: buildSpecCrate('acme__base').version,
      },
    };

    expect(answers.slice(1)).toEqual([inherited, inherited]);
  });

  it('fails where the record names another compiler, whatever the verdict', () =>
  {
    const run = buildSpecRun({
      end: refusedEnd,
      record: { success: true, value: { compilerDigest: 'f'.repeat(64), programs: [] } },
    });

    expect(readCrateAnswers(run, RECORDED_COMPILER_INTEGRITY)).toMatchObject({ success: false });
  });
});

describe('findUnsupportedCrateAnswers', () =>
{
  it('answers none for a project whose crates declare no setting', () =>
  {
    expect(findUnsupportedCrateAnswers(specProject.crates)).toBeNull();
  });
});
