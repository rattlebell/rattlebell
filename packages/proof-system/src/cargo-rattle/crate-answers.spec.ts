import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';

import type { CrateAnswer, ProofProject } from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { FinishedProof } from './crate-answers.ts';
import type { ToolRunEnd } from './diagnostic-lines.ts';
import type { CrateFindings, ProveEnd } from './prove-report.ts';
import type { SpecLine } from './spec-project.fixtures.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildSpecCrate } from '../proof-crate.fixtures.ts';
import { findUnsupportedCrateAnswers, readCrateAnswers } from './crate-answers.ts';
import { buildProveReportReader, emptyCrateFindings } from './prove-report.ts';
import { recordedCompilerIntegrity } from './sample-runs.fixtures.ts';
import {
  buildSpecCheck,
  buildSpecToolRun,
  checkRefusedLine,
  compilerBugMessages,
  machineFaultMessages,
  specErrorLine,
  specProgramProject,
  specProject,
} from './spec-project.fixtures.ts';
import { buildProofToolProject } from './tool-project.ts';

const toolProject = buildProofToolProject(specProject);

const provedEnd: ProveEnd = {
  reason: 'prove-finished',
  verdict: 'proved',
  exit_status: 0,
  goals: 0,
  errors: 0,
  message: null,
  assumed: [],
  assumed_may_lack: false,
  alone: [],
};

const buildSpecRecord = (crateNames: string[], programName = 'proof_root'): FinishedProof['record'] =>
{
  return {
    success: true,
    value: {
      format: 1,
      compiler_sha256: integrityToHexDigest(recordedCompilerIntegrity),
      programs: { [programName]: { crates: crateNames } },
    },
  };
};

const middleErrorLine = { ...specErrorLine, file: 'acme__middle/src/lib.rt' };

// An error of a whole crate, which has no place.
const crateErrorLine = { ...specErrorLine, file: null, line: null, column: null };

const wholeRecord = buildSpecRecord(['acme__base', 'acme__middle', 'acme__top', 'proof_root']);

const buildSpecRun = (params: {
  processEnd?: ToolRunEnd;
  end?: Partial<ProveEnd> | null;
  findings?: Record<string, Partial<CrateFindings>>;
  check?: CheckRun;
  record?: FinishedProof['record'];
  unreadableCause?: string;
}): FinishedProof =>
{
  const end = params.end === null ? null : { ...provedEnd, ...params.end };
  const foundCrates = Object.entries(params.findings ?? {}).map(([name, findings]) =>
  {
    return [packageNameSchema.parse(name), { ...emptyCrateFindings, ...findings }] as const;
  });

  return {
    toolProject: toolProject,
    end: params.processEnd ?? { kind: 'exited', exitCode: end?.exit_status ?? 0 },
    report: {
      findings: {
        crates: new Map(foundCrates),
        goalLineCount: 0,
        errorLineCount: 0,
      },
      end: end,
      unreadableCause: params.unreadableCause ?? null,
    },
    check: params.check ?? null,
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

const readSpecAnswers = (proof: FinishedProof): CheckAnswer[] =>
{
  return getAnswers(readCrateAnswers(proof, recordedCompilerIntegrity));
};

const refusedEnd: Partial<ProveEnd> = { verdict: 'refused', exit_status: 101 };

// The answers to a project the tool refuses with the error lines.
const readRefusedAnswers = (project: ProofProject, errorLines: SpecLine[]): CheckAnswer[] =>
{
  const refusedProject = buildProofToolProject(project);
  const run = buildSpecToolRun({
    reader: buildProveReportReader(refusedProject),
    lines: [...errorLines, { ...provedEnd, ...refusedEnd, errors: errorLines.length }],
    end: null,
  });

  return readSpecAnswers({ ...buildSpecRun({}), ...run, toolProject: refusedProject });
};

describe('readCrateAnswers', () =>
{
  it('names an assumed function for its crate and those above it, and one of the library of the compiler for each', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: { assumed: ['acme__middle::getpid', 'std::exit'] },
    }));

    expect(answers.map((answer) => answer.state === 'accepted' ? answer.cause.assumed.functionNames : null)).toEqual([
      ['std::exit'],
      ['acme__middle::getpid', 'std::exit'],
      ['acme__middle::getpid', 'std::exit'],
    ]);
  });

  it('says that the list of assumed functions may lack some where the tool says so', () =>
  {
    const [answer] = readSpecAnswers(buildSpecRun({ end: { assumed_may_lack: true } }));

    expect(answer).toMatchObject({ cause: { assumed: { functionNames: [], isComplete: false } } });
  });

  it.each<{ title: string; run: Parameters<typeof buildSpecRun>[0]; message: string; }>([
    {
      title: 'the output cannot be read',
      run: { unreadableCause: 'the output cannot be read' },
      message: 'the output cannot be read',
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
      run: { end: { ...refusedEnd, goals: 1 } },
      message: 'the output of cargo-rattle lacks some of the goals or errors it counts',
    },
    {
      title: 'the verdict is one it does not know',
      run: { end: { verdict: 'admitted' } },
      message: 'cargo-rattle exited with the code 0 with the verdict admitted: the last line',
    },
    {
      title: 'the tool failed',
      run: { end: { verdict: 'failed', exit_status: 1, message: 'the crate names itself' } },
      message: 'cargo-rattle exited with the code 1 with the verdict failed: the crate names itself',
    },
    {
      title: 'the compiler met a limit of its own, though the verdict is refused',
      run: { end: { verdict: 'refused', exit_status: 3 }, findings: { acme__base: {} } },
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
      run: { end: { alone: ['acme__top'] } },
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
    const [answer] = readSpecAnswers(buildSpecRun({ end: { verdict: 'timed_out', exit_status: 1 } }));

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

  it('says that the proofs do not support a crate before its foreign functions, and names it for the crate above it', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: {
        acme__base: {
          rejection: { message: 'it does not parse', place: null },
          unsupportedSettings: ['language-feature'],
        },
        acme__middle: {
          unsupportedSettings: ['language-feature', 'global-allocator'],
          foreignFunctionNames: ['acme__middle::getpid'],
          undecidedCause: 'compiler bug: no such block',
        },
      },
    }));

    expect(answers).toMatchObject([
      { state: 'refused', cause: { kind: 'source-rejected' } },
      {
        state: 'uncheckable',
        cause: { kind: 'setting-unsupported', settings: ['language-feature', 'global-allocator'] },
      },
      { state: 'uncheckable', cause: { kind: 'dependency-uncheckable', name: 'acme__middle' } },
    ]);
  });

  it.each<{ title: string; check: CheckRun; answer: CheckAnswer; }>([
    {
      title: 'cannot check a crate whose included file check reads',
      check: buildSpecCheck([{ reason: 'check-finished', verdict: 'checks', exit_status: 0 }]),
      answer: { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['include'] } },
    },
    {
      title: 'refuses a crate check refuses too, for what check says of its sources',
      check: buildSpecCheck([
        { ...specErrorLine, file: 'acme__top/src/lib.rt', message: 'an error of a crate above' },
        { ...middleErrorLine, message: 'compiler bug: no such block' },
        { ...middleErrorLine, message: 'no such file' },
        checkRefusedLine,
      ]),
      answer: {
        state: 'refused',
        cause: {
          kind: 'source-rejected',
          message: 'no such file',
          place: { path: 'src/lib.rt', line: 2, column: 1 },
        },
      },
    },
    ...[
      ...compilerBugMessages,
      ...machineFaultMessages,
      'interpreting this needs a type that is made from more types than `--max-type-depth` allows',
    ].map((message): { title: string; check: CheckRun; answer: CheckAnswer; } =>
    {
      return {
        title:
          `leaves a crate undecided where check meets a bug or a limit of the compiler, or a fault of the machine: ${message}`,
        check: buildSpecCheck([{ ...middleErrorLine, message: message }, checkRefusedLine]),
        answer: { state: 'undecided', cause: { kind: 'no-verdict', message: message } },
      };
    }),
    {
      title: 'leaves a crate undecided where a fault of the machine that names no file ended check',
      check: buildSpecCheck([
        { ...specErrorLine, message: "can't start a thread", file: null, line: null, column: null },
        checkRefusedLine,
      ]),
      answer: { state: 'undecided', cause: { kind: 'no-verdict', message: "can't start a thread" } },
    },
    {
      title: 'leaves a crate undecided where check runs into the bound of the run',
      check: buildSpecCheck([middleErrorLine], { kind: 'timed-out', timeoutSeconds: 60 }),
      answer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } },
    },
    {
      title: 'leaves a crate undecided where check ends otherwise than its last line says',
      check: buildSpecCheck([middleErrorLine, checkRefusedLine], { kind: 'exited', exitCode: 1 }),
      answer: {
        state: 'undecided',
        cause: {
          kind: 'no-verdict',
          message: 'cargo-rattle exited with the code 1, but its output names the code 101',
        },
      },
    },
    {
      title: 'leaves a crate undecided where check ends without a verdict',
      check: buildSpecCheck([]),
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
      check: buildSpecCheck([{ ...checkRefusedLine, version: 2 }]),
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
      check: testCase.check,
    }));

    expect(answers[1]).toEqual(testCase.answer);
  });

  it('leaves a crate undecided the compiler failed on for a bug of its own, and those above it', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: { acme__middle: { undecidedCause: 'compiler bug: no such block' } },
    }));

    expect(answers.map((answer) => answer.state)).toEqual(['undecided', 'undecided', 'undecided']);
    expect(answers[1]).toMatchObject({ cause: { message: 'compiler bug: no such block' } });
  });

  it('leaves a crate undecided whose proof ended at a fault of the machine, unless its sources are rejected too', () =>
  {
    const message = "can't write out/x.rto: No space left on device (os error 28)";
    const machineErrorLine = { ...crateErrorLine, crate: 'acme__base', message: message };
    const sourceErrorLine = { ...specErrorLine, crate: 'acme__base' };

    expect(readRefusedAnswers(specProject, [machineErrorLine])[0]).toEqual({
      state: 'undecided',
      cause: { kind: 'no-verdict', message: message },
    });
    expect(readRefusedAnswers(specProject, [machineErrorLine, sourceErrorLine])[0]).toMatchObject({
      state: 'refused',
      cause: { kind: 'source-rejected', message: 'nothing named `missing` is in scope' },
    });
  });

  it.each([
    '`acme__middle` and `proof_root` both define `global::extern-Held`',
    '`proof_root` and `acme__middle` both define `global::extern-Held`',
  ])('cannot check a library whose allocator clashes with the program above it, nor one above it: %s', (message) =>
  {
    const answers = readRefusedAnswers(specProject, [{ ...crateErrorLine, crate: 'proof_root', message: message }]);

    expect(answers).toMatchObject([
      { state: 'undecided' },
      { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['global-allocator'] } },
      { state: 'uncheckable', cause: { kind: 'dependency-uncheckable', name: 'acme__middle' } },
    ]);
  });

  it.each([
    {
      title: 'a program of the project whose allocator clashes with that of a library below it',
      project: specProgramProject,
      rootName: 'acme__app',
      message: '`acme__base` and `acme__app` both define `global::extern-Held`',
    },
    {
      title: 'a library above two whose allocators clash with each other',
      project: specProject,
      rootName: 'proof_root',
      message: '`acme__base` and `acme__middle` both define `global::extern-Held`',
    },
  ])('refuses $title', (testCase) =>
  {
    const answers = readRefusedAnswers(testCase.project, [
      { ...crateErrorLine, crate: testCase.rootName, message: testCase.message },
    ]);

    expect(answers.at(-1)).toEqual({
      state: 'refused',
      cause: { kind: 'source-rejected', message: testCase.message, place: null },
    });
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
    const proof = buildSpecRun({
      end: refusedEnd,
      record: { success: true, value: { format: 1, compiler_sha256: 'f'.repeat(64), programs: {} } },
    });

    expect(readCrateAnswers(proof, recordedCompilerIntegrity)).toMatchObject({ success: false });
  });
});

describe('findUnsupportedCrateAnswers', () =>
{
  it('answers none for a project whose crates declare no setting', () =>
  {
    expect(findUnsupportedCrateAnswers(specProject.crates)).toBeNull();
  });
});
