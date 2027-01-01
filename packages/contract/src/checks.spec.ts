import { describe, expect, it } from 'vitest';

import {
  buildPlatformCheckProgramKey,
  buildPlatformCheckResultKey,
  checkAnswerSchema,
  checkResultDocumentSchema,
  checkRunSchema,
  latestChecksSchema,
  packageCheckSchema,
  platformCheckCallerIdSchema,
  platformCheckResultFolderSchema,
  programSetSchema,
} from './checks.ts';
import { buildSpecAnthropicCompiler, buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import {
  ARCHIVE_PATH_MAX_LENGTH,
  CHECK_GOAL_MAX_COUNT,
  CHECK_SOURCE_MESSAGE_MAX_LENGTH,
  PACKAGE_LOCAL_NAME_MAX_LENGTH,
  PACKAGE_PROGRAM_MAX_BYTES,
  PACKAGE_PROGRAM_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
  PLATFORM_CHECK_RESULT_MAX_BYTES,
} from './limits.ts';
import { SPEC_BUILD_ARCHIVE, SPEC_COMPILER_INTEGRITY, SPEC_PROOF_KIT_ARCHIVE } from './listed-toolchains.fixtures.ts';
import { programNameSchema } from './names.ts';

const checkIdentity = { name: 'file_path', version: '1.2.0', compiler: buildSpecFoundationCompiler() };

const goal = {
  place: { path: 'src/join.rt', line: 42, column: 7 },
  functionName: 'file_path::join',
  message: 'postcondition not satisfied',
};

const acceptedAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: ['file_path::getpid'], isComplete: true } },
};
const refusedAnswer = { state: 'refused', cause: { kind: 'goals-unproved', goals: [goal], goalCount: 3 } };
const undecidedAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 7200 } };
const uncheckableAnswer = { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['axioms'] } };

const provenance = {
  proofSystem: { name: 'spec-prover', methodVersion: 1 },
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
  proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
  bellVersion: '0.9.0',
};

const queuedRun = { ...checkIdentity, progress: 'queued', queuedAt: '2026-12-20T09:00:00.000Z' };

const runningRun = {
  ...queuedRun,
  progress: 'running',
  startedAt: '2026-12-20T09:03:00.000Z',
  dependencies: { acme__strings: '0.4.1' },
};

const finishedRun = {
  ...queuedRun,
  progress: 'finished',
  finishedAt: '2026-12-20T09:12:00.000Z',
  dependencies: { acme__strings: '0.4.1' },
  answer: refusedAnswer,
  provenance: provenance,
  checkerImage: `sha256:${'0a'.repeat(32)}`,
};

describe('checkAnswerSchema', () =>
{
  const packageBelow = { name: 'acme__strings', version: '0.4.1' };

  it.each([
    acceptedAnswer,
    refusedAnswer,
    { state: 'refused', cause: { kind: 'source-rejected', message: 'unexpected token', place: goal.place } },
    { state: 'refused', cause: { kind: 'source-rejected', message: 'no root file', place: null } },
    { state: 'refused', cause: { kind: 'dependency-refused', ...packageBelow } },
    undecidedAnswer,
    { state: 'undecided', cause: { kind: 'no-verdict', message: 'the prover ran out of memory' } },
    { state: 'undecided', cause: { kind: 'not-reached' } },
    uncheckableAnswer,
    { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: [] } },
    { state: 'uncheckable', cause: { kind: 'dependency-uncheckable', ...packageBelow } },
  ])('keeps the answer $state with the cause $cause.kind', (answer) =>
  {
    expect(checkAnswerSchema.parse(answer)).toEqual(answer);
  });

  it.each([
    { case: 'the state pending', answer: { state: 'pending', cause: undecidedAnswer.cause } },
    { case: 'an answer without its cause', answer: { state: 'accepted' } },
    { case: 'the cause of another state', answer: { state: 'uncheckable', cause: refusedAnswer.cause } },
    { case: 'a kind of cause it does not know', answer: { state: 'refused', cause: { kind: 'budget-exceeded' } } },
    {
      case: 'an unsupported setting it does not name',
      answer: { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: [] } },
    },
  ])('refuses $case', (testCase) =>
  {
    expect(checkAnswerSchema.safeParse(testCase.answer).success).toBe(false);
  });

  it.each([
    { case: 'none', goals: [], isTaken: false },
    { case: 'as many as the limit', goals: Array(CHECK_GOAL_MAX_COUNT).fill(goal), isTaken: true },
    { case: 'one past the limit', goals: Array(CHECK_GOAL_MAX_COUNT + 1).fill(goal), isTaken: false },
    { case: 'one on line 0', goals: [{ ...goal, place: { ...goal.place, line: 0 } }], isTaken: false },
    { case: 'one in column 0', goals: [{ ...goal, place: { ...goal.place, column: 0 } }], isTaken: false },
    { case: 'one in no file', goals: [{ ...goal, place: { ...goal.place, path: '' } }], isTaken: false },
    { case: 'one without a message', goals: [{ ...goal, message: '' }], isTaken: false },
    {
      case: 'one with a message past its limit',
      goals: [{ ...goal, message: 'g'.repeat(PLATFORM_CHECK_GOAL_MAX_LENGTH + 1) }],
      isTaken: false,
    },
  ])('judges the goals of a refusal, $case: $isTaken', (testCase) =>
  {
    const cause = { kind: 'goals-unproved', goals: testCase.goals, goalCount: 200 };

    expect(checkAnswerSchema.safeParse({ state: 'refused', cause: cause }).success).toBe(testCase.isTaken);
  });

  it.each([
    { case: 'below its goals', goalCount: 1, isTaken: false },
    { case: 'equal to its goals', goalCount: 2, isTaken: true },
  ])('judges a count of goals $case: $isTaken', (testCase) =>
  {
    const cause = { kind: 'goals-unproved', goals: [goal, goal], goalCount: testCase.goalCount };

    expect(checkAnswerSchema.safeParse({ state: 'refused', cause: cause }).success).toBe(testCase.isTaken);
  });

  it.each([
    {
      case: 'more names than its limit',
      names: Array(PLATFORM_CHECK_ASSUMPTION_MAX_COUNT + 1).fill('file_path::open'),
    },
    { case: 'an empty name', names: [''] },
    { case: 'a name past its limit', names: ['n'.repeat(PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH + 1)] },
    { case: 'a name with a control character', names: [`file_path::${String.fromCodePoint(0x1b)}[31m`] },
    { case: 'a name with a line break at its end', names: ['file_path::open\n'] },
    { case: 'a name with half a surrogate pair', names: [String.fromCharCode(0xd800)] },
  ])('refuses assumed functions with $case', (testCase) =>
  {
    const cause = { kind: 'proved', assumed: { functionNames: testCase.names, isComplete: true } };

    expect(checkAnswerSchema.safeParse({ state: 'accepted', cause: cause }).success).toBe(false);
  });
});

describe('checkAnswerSchema over a list of too many entries', () =>
{
  const zeros = Array.from({ length: 5000 }, () => 0);

  it.each([
    { state: 'refused', cause: { kind: 'goals-unproved', goals: zeros, goalCount: zeros.length } },
    { state: 'accepted', cause: { kind: 'proved', assumed: { functionNames: zeros, isComplete: true } } },
    { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: zeros } },
    { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: zeros } },
  ])('names the count alone and no entry of $cause.kind', (answer) =>
  {
    const parsed = checkAnswerSchema.safeParse(answer);

    expect(parsed.error?.issues.map((issue) => issue.code)).toEqual(['too_big']);
  });

  it('refuses an empty list of settings and an empty list of goals', () =>
  {
    expect(
      checkAnswerSchema.safeParse({ state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: [] } })
        .success,
    )
      .toBe(false);
    expect(
      checkAnswerSchema.safeParse({ state: 'refused', cause: { kind: 'goals-unproved', goals: [], goalCount: 1 } })
        .success,
    ).toBe(false);
  });
});

describe('checkRunSchema', () =>
{
  it.each([queuedRun, runningRun, finishedRun])('keeps a run that is $progress', (run) =>
  {
    expect(checkRunSchema.parse(run)).toEqual(run);
  });

  it('keeps an answer from before proof systems, which has no cause and no provenance', () =>
  {
    const run = {
      ...finishedRun,
      compiler: buildSpecAnthropicCompiler(),
      answer: { state: 'refused', cause: null },
      provenance: null,
      checkerImage: null,
    };

    expect(checkRunSchema.parse(run)).toEqual(run);
  });

  it.each(['accepted', 'refused', 'undecided', 'uncheckable'])(
    'reads a cause of a kind it does not know as null on an answer %s',
    (state) =>
    {
      const run = { ...finishedRun, answer: { state: state, cause: { kind: 'from-a-newer-registry', weight: 3 } } };

      expect(checkRunSchema.parse(run)).toEqual({ ...finishedRun, answer: { state: state, cause: null } });
    },
  );

  it.each([
    {
      case: 'a malformed cause of a kind it knows',
      run: {
        ...finishedRun,
        answer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 'long' } },
      },
    },
    { case: 'a running check without its versions below', run: { ...runningRun, dependencies: undefined } },
    {
      case: 'a provenance without a proof kit',
      run: { ...finishedRun, provenance: { ...provenance, proofKitIntegrity: null } },
    },
  ])('refuses $case', (testCase) =>
  {
    expect(checkRunSchema.safeParse(testCase.run).success).toBe(false);
  });

  it('drops from the provenance what it does not know', () =>
  {
    const run = { ...finishedRun, provenance: { ...provenance, kernel: '6.18' } };

    expect(checkRunSchema.parse(run)).toEqual(finishedRun);
  });

  it('drops from the answer, its cause, and a goal what it does not know', () =>
  {
    const cause = { ...refusedAnswer.cause, goals: [{ ...goal, hint: 'split it' }], solver: 'spec-solver' };
    const run = { ...finishedRun, answer: { ...refusedAnswer, cause: cause, checkedAt: '2026-12-20T09:12:00.000Z' } };

    expect(checkRunSchema.parse(run)).toEqual(finishedRun);
  });

  it('keeps a count of goals below the goals, so one faulty entry never refuses the whole run', () =>
  {
    const cause = { kind: 'goals-unproved', goals: [goal, goal], goalCount: 1 };
    const run = { ...finishedRun, answer: { state: 'refused', cause: cause } };

    expect(checkRunSchema.parse(run)).toEqual(run);
  });
});

describe('latestChecksSchema', () =>
{
  const entry = { firstRun: finishedRun, versionCheckState: 'refused' };

  it.each(['accepted', 'pending', 'not-checked'])('keeps a first run beside the state %s of its version now', (state) =>
  {
    const checks = { finished: [{ ...entry, versionCheckState: state }], running: [runningRun] };

    expect(latestChecksSchema.parse(checks)).toEqual(checks);
  });

  it('refuses a first run that has not finished, and a running check that has not started', () =>
  {
    const unfinishedEntry = { ...entry, firstRun: { ...runningRun, answer: refusedAnswer } };

    expect(latestChecksSchema.safeParse({ finished: [unfinishedEntry], running: [] }).success).toBe(false);
    expect(latestChecksSchema.safeParse({ finished: [], running: [queuedRun] }).success).toBe(false);
  });

  it('drops from either list a check of a compiler or with a state it does not know, and keeps the others', () =>
  {
    const unknownCompiler = { ...checkIdentity.compiler, distribution: 'somebody' };
    const unknownAnswer = { state: 'waived', cause: null };

    expect(latestChecksSchema.parse({
      finished: [
        { ...entry, firstRun: { ...finishedRun, compiler: unknownCompiler } },
        { ...entry, firstRun: { ...finishedRun, answer: unknownAnswer } },
        entry,
      ],
      running: [{ ...runningRun, compiler: unknownCompiler }, runningRun],
    })).toEqual({ finished: [entry], running: [runningRun] });
  });
});

describe('checkResultDocumentSchema', () =>
{
  const document = { ...checkIdentity, formatVersion: 2, provenance: provenance, answer: acceptedAnswer };
  const program = { name: 'serve', integrity: SPEC_COMPILER_INTEGRITY, sizeBytes: 79_720 };
  const artifactEntry = { integrity: SPEC_COMPILER_INTEGRITY, sizeBytes: 9000 };

  it.each([acceptedAnswer, refusedAnswer, undecidedAnswer, uncheckableAnswer])(
    'keeps a document of the answer $state',
    (answer) =>
    {
      expect(checkResultDocumentSchema.parse({ ...document, answer: answer })).toEqual({ ...document, answer: answer });
    },
  );

  it('keeps the programs of an accepted version, the saved and the unsaved ones', () =>
  {
    const documentWithPrograms = {
      ...document,
      programs: [{ ...program, name: '2048' }, program],
      unsavedPrograms: ['fetch'],
    };

    expect(checkResultDocumentSchema.parse(documentWithPrograms)).toEqual(documentWithPrograms);
  });

  it('keeps the artifact entry of an accepted version', () =>
  {
    const documentWithEntry = { ...document, artifactEntry: artifactEntry };

    expect(checkResultDocumentSchema.parse(documentWithEntry)).toEqual(documentWithEntry);
  });

  it.each([
    {
      case: 'an artifact entry beside a refusal',
      document: { ...document, answer: refusedAnswer, artifactEntry: artifactEntry },
    },
    {
      case: 'a field of the artifact entry it does not know',
      document: { ...document, artifactEntry: { ...artifactEntry, key: '3c'.repeat(32) } },
    },
    { case: 'a program beside a refusal', document: { ...document, answer: refusedAnswer, programs: [program] } },
    {
      case: 'an unsaved program beside a refusal',
      document: { ...document, answer: refusedAnswer, unsavedPrograms: ['serve'] },
    },
    { case: 'an empty list of programs', document: { ...document, programs: [] } },
    { case: 'two programs of one name', document: { ...document, programs: [program, program] } },
    {
      case: 'a program both saved and unsaved',
      document: { ...document, programs: [program], unsavedPrograms: ['serve'] },
    },
    {
      case: 'more programs than a package has',
      document: {
        ...document,
        programs: Array.from({ length: PACKAGE_PROGRAM_MAX_COUNT + 1 }, (_, i) => ({ ...program, name: `p${i}` })),
      },
    },
    { case: 'a program without a byte', document: { ...document, programs: [{ ...program, sizeBytes: 0 }] } },
    {
      case: 'a program above its bound',
      document: { ...document, programs: [{ ...program, sizeBytes: PACKAGE_PROGRAM_MAX_BYTES + 1 }] },
    },
    { case: 'a field of a program it does not know', document: { ...document, programs: [{ ...program, mode: 493 }] } },
    { case: 'the format of an older checker', document: { ...document, formatVersion: 1 } },
    { case: 'a field it does not know', document: { ...document, durationSeconds: 27 } },
    {
      case: 'a fact of its making it does not know',
      document: { ...document, provenance: { ...provenance, kernel: '6.18' } },
    },
    {
      case: 'a fact of the proof system it does not know',
      document: {
        ...document,
        provenance: { ...provenance, proofSystem: { ...provenance.proofSystem, solver: 'spec-solver' } },
      },
    },
    {
      case: 'a fact of the compiler it does not know',
      document: { ...document, compiler: { ...checkIdentity.compiler, channel: 'preview' } },
    },
    {
      case: 'a field beside the state and the cause it does not know',
      document: { ...document, answer: { ...acceptedAnswer, checkedAt: '2026-12-20T09:12:00.000Z' } },
    },
    {
      case: 'a field of the cause it does not know',
      document: { ...document, answer: { ...undecidedAnswer, cause: { ...undecidedAnswer.cause, attempts: 2 } } },
    },
    {
      case: 'a field of a goal it does not know',
      document: {
        ...document,
        answer: { ...refusedAnswer, cause: { ...refusedAnswer.cause, goals: [{ ...goal, hint: 'split it' }] } },
      },
    },
    {
      case: 'the image of the checker, which the registry alone knows',
      document: { ...document, checkerImage: finishedRun.checkerImage },
    },
    { case: 'no provenance', document: { ...document, provenance: undefined } },
    { case: 'an answer without its cause', document: { ...document, answer: { state: 'refused', cause: null } } },
    {
      case: 'a cause of a kind it does not know',
      document: { ...document, answer: { state: 'refused', cause: { kind: 'budget-exceeded' } } },
    },
  ])('refuses $case', (testCase) =>
  {
    expect(checkResultDocumentSchema.safeParse(testCase.document).success).toBe(false);
  });

  // JSON escapes a control character in six bytes, the most any character of a message or a path takes.
  const escapedCharacter = String.fromCodePoint(0x01);
  // Three bytes of UTF-8 in one UTF-16 code unit, the most a character of a name takes.
  const longestName = String.fromCodePoint(0x20ac).repeat(PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH);
  const longestNames = Array(PLATFORM_CHECK_ASSUMPTION_MAX_COUNT).fill(longestName);
  const longestPlace = {
    path: escapedCharacter.repeat(ARCHIVE_PATH_MAX_LENGTH),
    line: Number.MAX_SAFE_INTEGER,
    column: Number.MAX_SAFE_INTEGER,
  };
  const longestGoal = {
    place: longestPlace,
    functionName: longestName,
    message: escapedCharacter.repeat(PLATFORM_CHECK_GOAL_MAX_LENGTH),
  };

  const longestPrograms = Array.from({ length: PACKAGE_PROGRAM_MAX_COUNT }, (_, i) =>
  {
    return {
      ...program,
      name: String(i).padStart(PACKAGE_LOCAL_NAME_MAX_LENGTH, '0'),
      sizeBytes: PACKAGE_PROGRAM_MAX_BYTES,
    };
  });

  const countLargestDocumentBytes = (answer: object, fields: object = {}): number =>
  {
    const longestVersion = `1.0.0-${'a'.repeat(250)}`;
    const largestDocument = checkResultDocumentSchema.parse({
      ...document,
      version: longestVersion,
      compiler: buildSpecFoundationCompiler(longestVersion),
      provenance: {
        ...provenance,
        proofSystem: { ...provenance.proofSystem, methodVersion: Number.MAX_SAFE_INTEGER },
        bellVersion: longestVersion,
      },
      answer: answer,
      ...fields,
    });

    return new TextEncoder().encode(JSON.stringify(largestDocument)).length;
  };

  it.each([
    {
      case: 'one unproved goal',
      answer: {
        state: 'refused',
        cause: { kind: 'goals-unproved', goals: [longestGoal], goalCount: Number.MAX_SAFE_INTEGER },
      },
    },
    {
      case: 'a rejected source',
      answer: {
        state: 'refused',
        cause: {
          kind: 'source-rejected',
          message: escapedCharacter.repeat(CHECK_SOURCE_MESSAGE_MAX_LENGTH),
          place: longestPlace,
        },
      },
    },
    {
      case: 'assumed functions, programs, and an artifact entry',
      answer: {
        state: 'accepted',
        cause: { kind: 'proved', assumed: { functionNames: longestNames, isComplete: false } },
      },
      fields: {
        programs: longestPrograms,
        artifactEntry: { ...artifactEntry, sizeBytes: Number.MAX_SAFE_INTEGER },
      },
    },
    {
      case: 'unsupported settings',
      answer: {
        state: 'uncheckable',
        cause: { kind: 'setting-unsupported', settings: longestNames },
      },
    },
  ])('holds its largest document of $case within the size limit', (testCase) =>
  {
    expect(countLargestDocumentBytes(testCase.answer, testCase.fields)).toBeLessThanOrEqual(
      PLATFORM_CHECK_RESULT_MAX_BYTES,
    );
  });

  it('takes a list of goals past the size limit, which a checker has to shorten', () =>
  {
    const goals = Array(CHECK_GOAL_MAX_COUNT).fill(longestGoal);
    const answer = { state: 'refused', cause: { kind: 'goals-unproved', goals: goals, goalCount: goals.length } };

    expect(countLargestDocumentBytes(answer)).toBeGreaterThan(PLATFORM_CHECK_RESULT_MAX_BYTES);
  });
});

describe('buildPlatformCheckResultKey', () =>
{
  it('keys the result by the folder of the registry and the caller id of the task', () =>
  {
    const key = buildPlatformCheckResultKey({
      resultFolder: platformCheckResultFolderSchema.parse('platform-checks/results'),
      callerId: platformCheckCallerIdSchema.parse('AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c'),
    });

    expect(key).toBe('platform-checks/results/AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c/result.json');
  });

  it.each(['', 'AROA/../other', 'AROA:task id', 'AROA:task\n'])('refuses the caller id %j', (callerId) =>
  {
    expect(platformCheckCallerIdSchema.safeParse(callerId).success).toBe(false);
  });

  it.each(['', '/results', 'results/', 'platform-checks//results', 'results folder'])(
    'refuses the result folder %j',
    (resultFolder) =>
    {
      expect(platformCheckResultFolderSchema.safeParse(resultFolder).success).toBe(false);
    },
  );
});

describe('buildPlatformCheckProgramKey', () =>
{
  it('keys a program by its name, below the folder of the result', () =>
  {
    const key = buildPlatformCheckProgramKey({
      resultFolder: platformCheckResultFolderSchema.parse('platform-checks/results'),
      callerId: platformCheckCallerIdSchema.parse('AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c'),
      programName: programNameSchema.parse('serve'),
    });

    expect(key).toBe('platform-checks/results/AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c/programs/serve');
  });
});

describe('programSetSchema', () =>
{
  const fields = { name: 'serve', target: 'x86_64-linux' };
  const served = {
    ...fields,
    state: 'served',
    integrity: SPEC_COMPILER_INTEGRITY,
    sizeBytes: 100,
    path: '/registry/programs/acme__http/1.0.0/x86_64-linux/00/serve',
    licensesPath: '/registry/program-licenses/acme__http/1.0.0/00.txt',
  };

  const parsePrograms = (programs: object[]): unknown =>
  {
    return programSetSchema.parse({ dependencies: {}, programs: programs }).programs;
  };

  it.each([
    { kind: 'license-not-open', name: 'acme__json', version: '1.0.0', license: 'GPL-3.0-only' },
    { kind: 'license-text-missing', name: 'acme__json', version: '1.0.0' },
    { kind: 'blocked', message: 'It deletes the home folder.' },
    { kind: 'file-missing' },
  ])('keeps a program withheld for $kind beside a served one', (cause) =>
  {
    const programs = [served, { ...fields, name: 'fetch', state: 'withheld', cause: cause }];

    expect(parsePrograms(programs)).toEqual(programs);
  });

  it('keeps a program above the bound of the checker, which can rise', () =>
  {
    const programs = [{ ...served, sizeBytes: PACKAGE_PROGRAM_MAX_BYTES + 1 }];

    expect(parsePrograms(programs)).toEqual(programs);
  });

  it('keeps a path with a query', () =>
  {
    const programs = [{ ...served, path: `${served.path}?token=a.b-c&expires=1` }];

    expect(parsePrograms(programs)).toEqual(programs);
  });

  it('reads a cause of an unknown kind as null', () =>
  {
    const withheld = { ...fields, state: 'withheld' };

    expect(parsePrograms([{ ...withheld, cause: { kind: 'too-young', until: 'tomorrow' } }]))
      .toEqual([{ ...withheld, cause: null }]);
  });

  it.each([
    { case: 'state', program: { ...served, state: 'moved' } },
    { case: 'target', program: { ...served, target: 'riscv64-linux' } },
  ])('drops a program of an unknown $case alone', (testCase) =>
  {
    expect(parsePrograms([testCase.program, served])).toEqual([served]);
  });

  it.each(['//evil.test/serve', 'https://evil.test/serve', 'programs/serve', '/a\\b', '/a#b', ''])(
    'refuses the path %j, which is none below the origin of the registry',
    (path) =>
    {
      const programs = [{ ...served, path: path }];

      expect(programSetSchema.safeParse({ dependencies: {}, programs: programs }).success).toBe(false);
    },
  );
});

describe('packageCheckSchema', () =>
{
  const compiler = buildSpecFoundationCompiler();

  it.each([[[]], [[{}]], [[{ acme__strings: '0.4.1' }, { acme__strings: '0.4.2' }]]])(
    'keeps the combinations %j of an accepted check',
    (combinations) =>
    {
      const check = { compiler: compiler, state: 'accepted', acceptedCombinations: combinations };

      expect(packageCheckSchema.parse(check)).toEqual(check);
    },
  );

  it('keeps the proof system of an accepted check', () =>
  {
    const check = {
      compiler: compiler,
      state: 'accepted',
      acceptedCombinations: [{}],
      proofSystem: provenance.proofSystem,
    };

    expect(packageCheckSchema.parse(check)).toEqual(check);
  });

  it('keeps the program sets of an accepted check', () =>
  {
    const check = {
      compiler: compiler,
      state: 'accepted',
      acceptedCombinations: [{}],
      programSets: [{ dependencies: {}, programs: [] }],
    };

    expect(packageCheckSchema.parse(check)).toEqual(check);
  });

  it('refuses an accepted check that does not say with which combinations', () =>
  {
    expect(packageCheckSchema.safeParse({ compiler: compiler, state: 'accepted' }).success).toBe(false);
  });

  it.each(['pending', 'refused', 'undecided', 'uncheckable'])('drops combinations from a check that is %s', (state) =>
  {
    const check = { compiler: compiler, state: state };

    expect(packageCheckSchema.parse({ ...check, acceptedCombinations: [{}] })).toStrictEqual(check);
  });
});
