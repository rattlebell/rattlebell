import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { ProofProject } from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { FinishedProof } from './crate-answers.ts';
import type { ToolRunEnd } from './diagnostic-lines.ts';
import type { CrateFinding, CrateFindingGoal, PackageFindings, ProveEnd } from './prove-report.ts';
import type { SpecLine } from './spec-project.fixtures.ts';
import type { UnsupportedSettingName } from './tool-project.ts';

import { SPEC_COMPILER_INTEGRITY } from '@rattlebell/contract/listed-toolchains.fixtures';
import { crateNameSchema, packageNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildSpecCrate } from '../proof-crate.fixtures.ts';
import { findUnsupportedCrateAnswers, readProofAnswers } from './crate-answers.ts';
import { buildProveReportReader } from './prove-report.ts';
import {
  buildSpecCheck,
  buildSpecToolRun,
  checkRefusedLine,
  compilerBugMessages,
  fullDiskMessage,
  machineFaultMessages,
  specErrorLine,
  specProgramProject,
  specProject,
  specProjectWithInternalCrates,
  specProjectWithPrograms,
  specProvedEnd,
} from './spec-project.fixtures.ts';
import { buildProofToolProject } from './tool-project.ts';

const toolProject = buildProofToolProject(specProject);

const specVerdict = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const specVerdictIntegrity = 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';

// The crates of each program, by the name of its crate.
const buildSpecRecord = (crateNamesByProgram: Record<string, string[]>): FinishedProof['record'] =>
{
  const programs = Object.entries(crateNamesByProgram).map(([programName, crateNames]) =>
  {
    return [programName, { crates: crateNames, verdict: specVerdict }] as const;
  });

  return {
    success: true,
    value: {
      format: 1,
      compiler_sha256: integrityToHexDigest(SPEC_COMPILER_INTEGRITY),
      programs: Object.fromEntries(programs),
    },
  };
};

const middleErrorLine = { ...specErrorLine, file: 'acme__middle/src/lib.rt' };

// An error of a whole crate, which has no place.
const crateErrorLine = { ...specErrorLine, file: null, line: null, column: null };

const packageNames = ['acme__base', 'acme__middle', 'acme__top'];

const wholeRecord = buildSpecRecord({ proof_root: [...packageNames, 'proof_root'] });

const buildSpecRun = (params: {
  processEnd?: ToolRunEnd;
  end?: Partial<ProveEnd> | null;
  findings?: Record<string, Partial<PackageFindings>>;
  check?: CheckRun;
  record?: FinishedProof['record'];
  unreadableCause?: string;
  handedCrateNames?: string[];
  takenCrateNames?: string[];
}): FinishedProof =>
{
  const foundPackages = Object.entries(params.findings ?? {}).map(([name, findings]) =>
  {
    const packageFindings: PackageFindings = { entries: [], goalCount: 0, ...findings };

    return [packageNameSchema.parse(name), packageFindings] as const;
  });
  const foundGoalCount = foundPackages.reduce((sum, [, packageFindings]) => sum + packageFindings.goalCount, 0);
  const end = params.end === null ? null : { ...specProvedEnd, goals: foundGoalCount, ...params.end };

  return {
    toolProject: toolProject,
    end: params.processEnd ?? { kind: 'exited', exitCode: end?.exit_status ?? 0 },
    report: {
      findings: {
        findingsByPackage: new Map(foundPackages),
        errorLineCount: 0,
        takenCrateNames: params.takenCrateNames ?? [],
      },
      end: end,
      unreadableCause: params.unreadableCause ?? null,
      strayLine: null,
    },
    check: params.check ?? null,
    record: params.record ?? wholeRecord,
    handedCrateNames: (params.handedCrateNames ?? []).map((name) => crateNameSchema.parse(name)),
    lastErrorLine: 'the last line',
  };
};

const readSpecAnswers = (proof: FinishedProof): CheckAnswer[] =>
{
  const result = readProofAnswers(proof, SPEC_COMPILER_INTEGRITY);

  if (!result.success)
  {
    throw new Error(`No answer: ${result.error}`);
  }

  return result.value.crates.map((crate) => crate.answer);
};

const toolProjectWithPrograms = buildProofToolProject(specProjectWithPrograms);

// The crate of 2048 has the name program.
const programsRecord = buildSpecRecord({
  serve: [...packageNames, 'serve'],
  program: [...packageNames, 'program'],
});

const refusedEnd: Partial<ProveEnd> = { verdict: 'refused', exit_status: 101 };

const specGoal: CrateFindingGoal = {
  kind: 'goal',
  message: 'returns : ⟦result ≡ 2⟧',
  place: { path: 'src/lib.rt', line: 4, column: 5 },
  declaration: 'volume',
  isTimedOut: false,
  details: {},
};

const buildRejection = (message: string): CrateFinding =>
{
  return { kind: 'rejection', message: message, place: null };
};

const buildUnsupported = (settingName: UnsupportedSettingName): CrateFinding =>
{
  return { kind: 'unsupported-setting', message: 'not yet', place: null, settingName: settingName };
};

const buildForeignCall = (functionName: string): CrateFinding =>
{
  return { kind: 'foreign-call', message: 'it is foreign', place: null, foreignFunctionName: functionName };
};

// The answers to a project the tool refuses with the error lines.
const readRefusedAnswers = (project: ProofProject, errorLines: SpecLine[]): CheckAnswer[] =>
{
  const refusedProject = buildProofToolProject(project);
  const run = buildSpecToolRun({
    reader: buildProveReportReader(refusedProject),
    lines: [...errorLines, { ...specProvedEnd, ...refusedEnd, errors: errorLines.length }],
    end: null,
  });

  return readSpecAnswers({ ...buildSpecRun({}), ...run, toolProject: refusedProject });
};

describe('readProofAnswers', () =>
{
  it('keeps the number of errors of a cut step apart from the number of open goals', () =>
  {
    const proof = buildSpecRun({
      end: { ...refusedEnd, errors_found: 120, errors_listed: 100 },
      findings: { acme__base: { entries: [specGoal], goalCount: 200 } },
    });

    expect(readProofAnswers(proof, SPEC_COMPILER_INTEGRITY)).toMatchObject({
      success: true,
      value: {
        truncatedErrors: { found: 120, listed: 100 },
        findings: { isComplete: false },
      },
    });
    expect(readSpecAnswers(proof)[0]).toMatchObject({ state: 'refused', cause: { goalCount: 200 } });
  });

  it('keeps the warning without guessing how many errors the tool listed', () =>
  {
    const proof = buildSpecRun({
      end: { ...refusedEnd, errors_found: 200 },
      findings: { acme__base: { entries: [buildRejection('invalid source')] } },
    });

    expect(readProofAnswers(proof, SPEC_COMPILER_INTEGRITY)).toMatchObject({
      success: true,
      value: { truncatedErrors: { found: 200, listed: null } },
    });
  });

  it('gives no verdict where the tool says proved but also reports omitted errors', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({ end: { errors_found: 120, errors_listed: 100 } }));

    expect(answers).toHaveLength(3);
    for (const answer of answers)
    {
      expect(answer).toMatchObject({ state: 'undecided', cause: { kind: 'no-verdict' } });
    }
  });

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
      message: 'cargo-rattle proved acme__top alone, as a part of no program',
    },
    {
      title: 'the record of the proof cannot be read',
      run: { record: { success: false, error: 'the record of the proof has a form that is not known' } },
      message: 'cargo-rattle says proved, but the record of the proof has a form that is not known',
    },
    {
      title: 'the record of the proof is of another program',
      run: { record: buildSpecRecord({ acme__top: [...packageNames, 'proof_root'] }) },
      message: 'cargo-rattle says proved, but the record of the proof names acme__top, not proof_root',
    },
    {
      title: 'the record of the proof lacks a crate',
      run: { record: buildSpecRecord({ proof_root: ['acme__base', 'acme__top', 'proof_root'] }) },
      message: 'cargo-rattle says proved, but the record of the proof lacks acme__middle',
    },
    {
      title: 'the record of the proof holds a crate of no package',
      run: {
        record: buildSpecRecord({ proof_root: ['acme__base', 'acme__middle', 'acme__top', 'proof_root', 'other'] }),
      },
      message: 'cargo-rattle says proved, but the record of the proof holds other, none of the project',
    },
    {
      title: 'the tool refuses a project whose proof was handed built crates',
      run: {
        end: refusedEnd,
        findings: { acme__top: { entries: [buildRejection('it does not parse')] } },
        handedCrateNames: ['acme__base', 'acme__middle'],
        takenCrateNames: ['acme__base', 'acme__middle'],
      },
      message:
        'cargo-rattle exited with the code 101 with the verdict refused: the last line, and it was handed the built crates acme__base, acme__middle',
    },
    {
      title: 'the proof did not take a crate it was handed',
      run: { handedCrateNames: ['acme__base', 'acme__middle'], takenCrateNames: ['acme__base'] },
      message: 'cargo-rattle says proved, but it did not take the built crates acme__middle',
    },
    {
      title: 'the proof took a crate nobody handed over',
      run: { handedCrateNames: ['acme__base'], takenCrateNames: ['acme__base', 'acme__middle'] },
      message: 'cargo-rattle says proved, but it took acme__middle, which nobody handed it as built',
    },
  ])('leaves each crate undecided where $title', (testCase) =>
  {
    const answer: CheckAnswer = { state: 'undecided', cause: { kind: 'no-verdict', message: testCase.message } };

    expect(readSpecAnswers(buildSpecRun(testCase.run))).toEqual([answer, answer, answer]);
  });

  it('accepts each crate of a proof that took the crates it was handed, and says that its assumed functions may lack some', () =>
  {
    const answer: CheckAnswer = {
      state: 'accepted',
      cause: { kind: 'proved', assumed: { functionNames: [], isComplete: false } },
    };

    expect(readSpecAnswers(buildSpecRun({
      end: { assumed_may_lack: true },
      handedCrateNames: ['acme__base', 'acme__middle'],
      takenCrateNames: ['acme__middle', 'acme__base'],
    }))).toEqual([answer, answer, answer]);
  });

  it('answers the timeout of a proof that was handed built crates as one', () =>
  {
    const answer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } };

    expect(readSpecAnswers(buildSpecRun({
      processEnd: { kind: 'timed-out', timeoutSeconds: 60 },
      end: null,
      handedCrateNames: ['acme__base'],
      takenCrateNames: ['acme__base'],
    }))).toEqual([answer, answer, answer]);
  });

  it('names the bound of the tool where a step of it ran out of time', () =>
  {
    const [answer] = readSpecAnswers(buildSpecRun({ end: { verdict: 'timed_out', exit_status: 1 } }));

    expect(answer).toEqual({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } });
  });

  it('takes a rejection before the open goals of a crate, and those before its foreign functions', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: {
        acme__base: {
          entries: [
            buildForeignCall('acme__base::getpid'),
            specGoal,
            buildRejection('nothing named `missing` is in scope'),
            buildRejection('a later error'),
          ],
          goalCount: 1,
        },
        acme__middle: { entries: [buildForeignCall('acme__middle::getpid'), specGoal], goalCount: 3 },
        acme__top: { entries: [buildForeignCall('acme__top::getpid'), buildForeignCall('acme__top::getpid')] },
      },
    }));

    expect(answers).toEqual([
      {
        state: 'refused',
        cause: { kind: 'source-rejected', message: 'nothing named `missing` is in scope', place: null },
      },
      {
        state: 'refused',
        cause: {
          kind: 'goals-unproved',
          goals: [{ place: specGoal.place, functionName: 'volume', message: 'returns : ⟦result ≡ 2⟧' }],
          goalCount: 3,
        },
      },
      { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: ['acme__top::getpid'] } },
    ]);
  });

  it('answers with as many goals as the contract takes', () =>
  {
    const [answer] = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: { acme__base: { entries: Array.from({ length: 101 }, () => specGoal), goalCount: 101 } },
    }));

    expect(answer).toMatchObject({ cause: { goals: { length: 100 }, goalCount: 101 } });
  });

  it('says that the proofs do not support a crate before its foreign functions, and names it for the crate above it', () =>
  {
    const answers = readSpecAnswers(buildSpecRun({
      end: refusedEnd,
      findings: {
        acme__base: { entries: [buildUnsupported('language-feature'), buildRejection('it does not parse')] },
        acme__middle: {
          entries: [
            { kind: 'undecided', message: 'compiler bug: no such block', place: null },
            buildForeignCall('acme__middle::getpid'),
            buildUnsupported('language-feature'),
            buildUnsupported('language-feature'),
            buildUnsupported('global-allocator'),
          ],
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
      findings: {
        acme__middle: { entries: [{ kind: 'unread-include', message: 'it needs a UTF-8 file', place: null }] },
      },
      check: testCase.check,
    }));

    expect(answers[1]).toEqual(testCase.answer);
  });

  it('leaves a crate undecided whose proof ended at a fault of the machine, and those above it, unless its sources are rejected too', () =>
  {
    const machineErrorLine = { ...crateErrorLine, crate: 'acme__base', message: fullDiskMessage };
    const sourceErrorLine = { ...specErrorLine, crate: 'acme__base' };

    expect(readRefusedAnswers(specProject, [machineErrorLine])).toEqual([
      { state: 'undecided', cause: { kind: 'no-verdict', message: fullDiskMessage } },
      { state: 'undecided', cause: { kind: 'not-reached' } },
      { state: 'undecided', cause: { kind: 'not-reached' } },
    ]);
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
      findings: { acme__base: { entries: [buildRejection('it does not parse')] } },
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

    expect(readProofAnswers(proof, SPEC_COMPILER_INTEGRITY)).toMatchObject({ success: false });
  });

  it('answers each program of the package with the file its verdict is of, and never the generated one', () =>
  {
    const proof = { ...buildSpecRun({ record: programsRecord }), toolProject: toolProjectWithPrograms };

    expect(readProofAnswers(proof, SPEC_COMPILER_INTEGRITY)).toMatchObject({
      success: true,
      value: {
        programs: [
          { name: 'serve', crateName: 'serve', integrity: specVerdictIntegrity },
          { name: '2048', crateName: 'program', integrity: specVerdictIntegrity },
        ],
      },
    });
    expect(readProofAnswers(buildSpecRun({}), SPEC_COMPILER_INTEGRITY)).toMatchObject({
      success: true,
      value: { programs: [] },
    });
  });

  // The process agrees with the last line about its exit status. The record covers both programs and every crate.
  // Each of these contradictions alone must keep the programs out of the answer.
  it.each([
    {
      title: 'the tool and its report agree on a nonzero exit status',
      end: { ...specProvedEnd, exit_status: 101 },
      message: 'cargo-rattle says proved, but not without a goal or an error',
    },
    {
      title: 'the last line counts an error that never arrived',
      end: { ...specProvedEnd, errors: 1 },
      message: 'the output of cargo-rattle lacks some of the goals or errors it counts',
    },
    {
      title: 'the last line counts a goal that never arrived',
      end: { ...specProvedEnd, goals: 1 },
      message: 'the output of cargo-rattle lacks some of the goals or errors it counts',
    },
  ])('leaves every crate undecided despite a proved verdict where $title', ({ end, message }) =>
  {
    const run = buildSpecToolRun({ reader: buildProveReportReader(toolProjectWithPrograms), lines: [end], end: null });
    const proof = { ...buildSpecRun({ record: programsRecord }), ...run, toolProject: toolProjectWithPrograms };
    const answer: CheckAnswer = { state: 'undecided', cause: { kind: 'no-verdict', message: message } };

    expect(readProofAnswers(proof, SPEC_COMPILER_INTEGRITY)).toMatchObject({
      success: true,
      value: { crates: [{ answer: answer }, { answer: answer }, { answer: answer }], programs: [] },
    });
  });

  it('answers no program where the tool refuses the project', () =>
  {
    const proof = {
      ...buildSpecRun({ end: refusedEnd, findings: { acme__top: { goalCount: 1 } }, record: programsRecord }),
      toolProject: toolProjectWithPrograms,
    };

    expect(readProofAnswers(proof, SPEC_COMPILER_INTEGRITY)).toMatchObject({
      success: true,
      value: { programs: [] },
    });
  });

  it.each([
    {
      title: 'lacks a program of the package',
      record: buildSpecRecord({ serve: [...packageNames, 'serve'] }),
      message: 'cargo-rattle says proved, but the record of the proof names serve, not serve, program',
    },
    {
      title: 'lacks a crate below one of the programs',
      record: buildSpecRecord({ serve: [...packageNames, 'serve'], program: ['acme__top', 'program'] }),
      message: 'cargo-rattle says proved, but the record of the proof lacks acme__base, acme__middle',
    },
  ])('accepts nothing where the record $title', (testCase) =>
  {
    const answer: CheckAnswer = { state: 'undecided', cause: { kind: 'no-verdict', message: testCase.message } };

    expect(readSpecAnswers({
      ...buildSpecRun({ record: testCase.record }),
      toolProject: toolProjectWithPrograms,
    })).toEqual([answer, answer, answer]);
  });

  it('names a foreign function a program declares as assumed for the root alone', () =>
  {
    const answers = readSpecAnswers({
      ...buildSpecRun({ end: { assumed: ['program::getpid'] }, record: programsRecord }),
      toolProject: toolProjectWithPrograms,
    });

    expect(answers.map((answer) => answer.state === 'accepted' ? answer.cause.assumed.functionNames : null)).toEqual([
      [],
      [],
      ['program::getpid'],
    ]);
  });
});

describe('readProofAnswers, for packages with internal crates', () =>
{
  const internalToolProject = buildProofToolProject(specProjectWithInternalCrates);
  const programCrateNames = [
    'acme__base___table',
    'acme__base',
    'acme__top___codec',
    'acme__top',
    'acme__top___frame',
  ];
  const generatedCrateNames = [
    'acme__base___table',
    'acme__base',
    'acme__top___codec',
    'acme__top',
    'acme__top___spare',
    'proof_root',
  ];
  const internalRecord = buildSpecRecord({
    serve: [...programCrateNames, 'serve'],
    program: [...programCrateNames, 'program'],
    proof_root: generatedCrateNames,
  });

  const readInternalAnswers = (params: Parameters<typeof buildSpecRun>[0]): CheckAnswer[] =>
  {
    return readSpecAnswers({
      ...buildSpecRun({ record: internalRecord, ...params }),
      toolProject: internalToolProject,
    });
  };

  it('accepts each package where the record names every one of its crates', () =>
  {
    expect(readInternalAnswers({}).map((answer) => answer.state)).toEqual(['accepted', 'accepted']);
  });

  it('names a function an internal crate assumes for its package and those above it', () =>
  {
    const answers = readInternalAnswers({
      end: { assumed: ['acme__base___table::getpid', 'acme__top___spare::exit'] },
    });

    expect(answers).toMatchObject([
      { cause: { assumed: { functionNames: ['acme__base___table::getpid'] } } },
      { cause: { assumed: { functionNames: ['acme__base___table::getpid', 'acme__top___spare::exit'] } } },
    ]);
  });

  it.each([
    {
      title: 'an internal crate below a program',
      record: buildSpecRecord({
        serve: [...programCrateNames, 'serve'],
        program: [...programCrateNames.filter((name) => name !== 'acme__top___frame'), 'program'],
        proof_root: generatedCrateNames,
      }),
      message: 'cargo-rattle says proved, but the record of the proof lacks acme__top___frame',
    },
    {
      title: 'an internal crate that no program of the package reaches',
      record: buildSpecRecord({
        serve: [...programCrateNames, 'serve'],
        program: [...programCrateNames, 'program'],
        proof_root: generatedCrateNames.filter((name) => name !== 'acme__top___spare'),
      }),
      message: 'cargo-rattle says proved, but the record of the proof lacks acme__top___spare',
    },
  ])('accepts nothing where the record lacks $title', ({ record, message }) =>
  {
    const answer: CheckAnswer = { state: 'undecided', cause: { kind: 'no-verdict', message: message } };

    expect(readInternalAnswers({ record: record })).toEqual([answer, answer]);
  });

  it('refuses the package of an internal crate with an open goal, and names that package to the one above', () =>
  {
    const goalLine = {
      reason: 'goal',
      crate: 'acme__base___table',
      declaration: 'volume',
      name: 'returns',
      message: '⟦result ≡ 2⟧',
      file: 'acme__base___table/src/lib.rt',
      line: 4,
      column: 5,
    };
    const run = buildSpecToolRun({
      reader: buildProveReportReader(internalToolProject),
      lines: [goalLine, { ...specProvedEnd, ...refusedEnd, goals: 1 }],
      end: null,
    });

    expect(readSpecAnswers({ ...buildSpecRun({}), ...run, toolProject: internalToolProject })).toMatchObject([
      {
        state: 'refused',
        cause: { kind: 'goals-unproved', goals: [{ place: { path: 'crates/table/src/lib.rt' } }], goalCount: 1 },
      },
      { state: 'refused', cause: { kind: 'dependency-refused', name: 'acme__base' } },
    ]);
  });
});

describe('findUnsupportedCrateAnswers', () =>
{
  it('answers none for a project whose crates declare no setting', () =>
  {
    expect(findUnsupportedCrateAnswers(specProject.crates)).toBeNull();
  });

  it.each([
    { title: 'an unproved module', fields: { unprovedModules: ['io'] }, setting: 'unproved' },
    { title: 'an axiom', fields: { axioms: ['clock'] }, setting: 'axioms' },
  ])('answers $title of a package with internal crates for the package, and names it above', ({ fields, setting }) =>
  {
    const crates = specProjectWithInternalCrates.crates.map((crate) =>
    {
      return crate.name === 'acme__base' ? { ...crate, ...fields } : crate;
    });

    expect(findUnsupportedCrateAnswers(crates)).toMatchObject([
      { name: 'acme__base', answer: { cause: { kind: 'setting-unsupported', settings: [setting] } } },
      { name: 'acme__top', answer: { cause: { kind: 'dependency-uncheckable', name: 'acme__base' } } },
    ]);
  });
});
