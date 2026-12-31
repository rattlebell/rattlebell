import type { GoalDetails } from '../proof-system.ts';
import type { ProveReport } from './prove-report.ts';
import type { SpecLine } from './spec-project.fixtures.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { buildProveReportReader, KEPT_GOAL_MAX_COUNT, lacksIncludedFile, listFindingsOfKind } from './prove-report.ts';
import {
  compilerBugMessages,
  machineFaultMessages,
  readSpecLines,
  specErrorLine,
  specProject,
  specProjectWithInternalCrates,
  specProjectWithPrograms,
} from './spec-project.fixtures.ts';
import { buildProofToolProject } from './tool-project.ts';

const baseName = packageNameSchema.parse('acme__base');
const topName = packageNameSchema.parse('acme__top');

const goalLine = {
  reason: 'goal',
  crate: 'acme__base',
  declaration: 'volume',
  name: 'returns',
  message: '⟦result ≡ 2⟧ where result = 1',
  file: 'acme__base/src/lib.rt',
  line: 4,
  column: 5,
};

const errorLine = { ...specErrorLine, crate: 'acme__base' };
const errorPlace = { path: 'src/lib.rt', line: 2, column: 1 };

const finishedLine = {
  reason: 'prove-finished',
  verdict: 'proved',
  exit_status: 0,
  goals: 0,
  errors: 0,
  message: null,
};

const readSpecReport = (lines: SpecLine[]): ProveReport =>
{
  return readSpecLines(buildProveReportReader(buildProofToolProject(specProject)), lines);
};

const detailedGoalLine = {
  ...goalLine,
  broken_by: { how: 'fits', values: [{ name: 'balance.old', value: '7', group: 'arg' }], caveat: 'it left out a fact' },
  facts: [
    { name: 'loop-step', text: 'volume-loop-step → Type κ', given: true },
    { name: 'args', text: '{ limit : ℕ; }', given: false },
  ],
  notes: ['does not hold'],
  paste: [{ purpose: 'answer', file: 'proofs/', text: 'an answer\n' }],
};

// Of the one goal of the line, in a project whose root has programs beside it.
const readSpecGoalDetails = (line: SpecLine): GoalDetails =>
{
  const report = readSpecLines(buildProveReportReader(buildProofToolProject(specProjectWithPrograms)), [line]);
  const [goal] = [...report.findings.findingsByPackage.values()].flatMap((findings) =>
  {
    return listFindingsOfKind(findings, 'goal');
  });

  if (goal === undefined)
  {
    throw new Error(`The line holds no goal: ${report.unreadableCause}`);
  }

  return goal.details;
};

describe('buildProveReportReader', () =>
{
  it('reads both counts when the compiler lists only a part of the errors', () =>
  {
    const line = { ...finishedLine, verdict: 'refused', exit_status: 101, errors_found: 120, errors_listed: 100 };

    expect(readSpecReport([line])).toMatchObject({
      unreadableCause: null,
      end: { errors_found: 120, errors_listed: 100 },
    });
  });

  it('skips a line whose reason it does not know, and keys it does not know', () =>
  {
    const report = readSpecReport([{ reason: 'timing', seconds: 3 }, { ...finishedLine, seconds: 3 }]);

    expect(report).toMatchObject({ unreadableCause: null, end: { verdict: 'proved', exit_status: 0 } });
  });

  it.each([
    { title: 'a text that is no JSON', line: 'Traceback (most recent call last):' },
    { title: 'JSON that is no object with a reason', line: '[]' },
    { title: 'a version of the form it does not know', line: { ...finishedLine, version: 2 } },
    { title: 'a known reason in a form it does not know', line: { ...goalLine, declaration: null } },
    { title: 'a taken crate whose name is no text', line: { reason: 'crate-taken', crate: null } },
    { title: 'a goal of a crate the project does not hold', line: { ...goalLine, crate: 'std' } },
    { title: 'a goal outside the sources of its crate', line: { ...goalLine, file: 'acme__top/src/lib.rt' } },
    { title: 'an error of a crate the project does not hold', line: { ...errorLine, crate: 'std' } },
  ])('finds the output unreadable for $title, whatever follows', (testCase) =>
  {
    const report = readSpecReport([testCase.line, finishedLine]);

    expect(report.unreadableCause).not.toBeNull();
    expect(report.end).toBeNull();
  });

  it('finds the output unreadable for a line that follows the last one', () =>
  {
    expect(readSpecReport([finishedLine, goalLine]).unreadableCause).toBe(
      'the output of cargo-rattle cannot be read: a line of it follows the one that ends it',
    );
  });

  it('keeps the first goals of a package up to its bound, each error behind them, and counts each goal', () =>
  {
    const goalLines = Array.from({ length: KEPT_GOAL_MAX_COUNT + 1 }, (_, i) => ({ ...goalLine, line: i + 1 }));
    const report = readSpecReport([...goalLines, errorLine]);
    const findings = report.findings.findingsByPackage.get(baseName);

    expect(findings?.entries).toHaveLength(KEPT_GOAL_MAX_COUNT + 1);
    expect(findings?.entries.at(-2)?.place?.line).toBe(KEPT_GOAL_MAX_COUNT);
    expect(findings?.entries.at(-1)?.kind).toBe('rejection');
    expect(findings?.goalCount).toBe(KEPT_GOAL_MAX_COUNT + 1);
  });

  it.each([
    { title: 'one the search found no proof of', fields: { status: 'open' }, isTimedOut: false },
    { title: 'one the search gave up on at a limit', fields: { status: 'timed_out' }, isTimedOut: true },
    { title: 'one of a tool that does not say how its proof ended', fields: {}, isTimedOut: false },
  ])('names the function of a goal as the proofs do, for $title', (testCase) =>
  {
    const report = readSpecReport([{ ...goalLine, ...testCase.fields }]);

    expect(report.findings.findingsByPackage.get(baseName)).toEqual({
      entries: [{
        kind: 'goal',
        message: 'returns : ⟦result ≡ 2⟧ where result = 1',
        place: { path: 'src/lib.rt', line: 4, column: 5 },
        declaration: 'volume',
        isTimedOut: testCase.isTimedOut,
        details: {},
      }],
      goalCount: 1,
    });
  });

  it('keeps what the tool says of a goal, and the facts it gives apart from what the author has to write', () =>
  {
    expect(readSpecGoalDetails(detailedGoalLine)).toEqual({
      brokenBy: { values: [{ name: 'balance.old', value: '7' }], caveat: 'it left out a fact' },
      facts: [{ name: 'args', text: '{ limit : ℕ; }' }],
      givens: [{ name: 'loop-step', type: 'volume-loop-step → Type κ' }],
      notes: ['does not hold'],
      pastes: [{ purpose: 'answer', destination: { kind: 'folder', path: 'proofs' }, text: 'an answer\n' }],
    });
  });

  it('tells that the tool names nothing from a goal it says nothing of', () =>
  {
    const emptyDetails = { broken_by: null, facts: [], notes: [], paste: [] };

    expect(readSpecGoalDetails({ ...goalLine, ...emptyDetails })).toStrictEqual({
      brokenBy: null,
      facts: [],
      givens: [],
      notes: [],
      pastes: [],
    });
    expect(readSpecGoalDetails(goalLine)).toStrictEqual({});
  });

  it.each([
    { title: 'values without an entry', change: { broken_by: { values: [], caveat: null } }, absent: ['brokenBy'] },
    {
      title: 'a value that is no text',
      change: { broken_by: { values: [{ name: 'a', value: 7 }], caveat: null } },
      absent: ['brokenBy'],
    },
    {
      title: 'values without a caveat',
      change: { broken_by: { values: [{ name: 'a', value: '7' }] } },
      absent: ['brokenBy'],
    },
    { title: 'a fact without its mark', change: { facts: [{ name: 'a', text: 'b' }] }, absent: ['facts', 'givens'] },
    { title: 'a note that is no text', change: { notes: [{ text: 'a' }] }, absent: ['notes'] },
    {
      title: 'a paste without a text',
      change: { paste: [{ purpose: 'answer', file: 'proofs/' }] },
      absent: ['pastes'],
    },
    {
      title: 'a paste outside the package',
      change: { paste: [{ purpose: 'answer', file: '../proofs/', text: '' }] },
      absent: ['pastes'],
    },
  ])('leaves out $title alone, and keeps the goal with the rest', (testCase) =>
  {
    const wholeDetails = readSpecGoalDetails(detailedGoalLine);
    const expectedEntries = Object.entries(wholeDetails).filter(([name]) => !testCase.absent.includes(name));

    expect(readSpecGoalDetails({ ...detailedGoalLine, ...testCase.change })).toStrictEqual(
      Object.fromEntries(expectedEntries),
    );
  });

  it.each([
    { toolPurpose: 'answer', purpose: 'answer' },
    { toolPurpose: 'default_tactic', purpose: 'default-tactic' },
    { toolPurpose: 'invariants', purpose: 'invariants' },
    { toolPurpose: 'other', purpose: 'other' },
    { toolPurpose: 'lemma', purpose: 'other' },
  ])('calls the purpose $toolPurpose of a paste $purpose', (testCase) =>
  {
    const paste = { purpose: testCase.toolPurpose, file: 'proofs/Lib.antt', text: '' };

    expect(readSpecGoalDetails({ ...goalLine, paste: [paste] }).pastes).toEqual([
      { purpose: testCase.purpose, destination: { kind: 'file', path: 'proofs/Lib.antt' }, text: '' },
    ]);
  });

  it('names the place of a paste for a program below bins/ in its package', () =>
  {
    const details = readSpecGoalDetails({
      ...goalLine,
      crate: 'serve',
      file: 'serve/src/main.rt',
      paste: [
        { purpose: 'answer', file: 'proofs/', text: '' },
        { purpose: 'invariants', file: 'proofs/Invariants.antt', text: '' },
      ],
    });

    expect(details.pastes?.map((paste) => paste.destination)).toEqual([
      { kind: 'folder', path: 'bins/serve/proofs' },
      { kind: 'file', path: 'bins/serve/proofs/Invariants.antt' },
    ]);
  });

  it('holds a goal of an internal crate against its package, with its places and pastes as they stand there', () =>
  {
    const reader = buildProveReportReader(buildProofToolProject(specProjectWithInternalCrates));
    const report = readSpecLines(reader, [{
      ...goalLine,
      crate: 'acme__top___codec',
      file: 'acme__top___codec/src/lib.rt',
      paste: [{ purpose: 'answer', file: 'proofs/', text: '' }],
    }]);

    expect([...report.findings.findingsByPackage]).toMatchObject([
      [topName, {
        entries: [{
          kind: 'goal',
          place: { path: 'crates/codec/src/lib.rt', line: 4, column: 5 },
          details: { pastes: [{ destination: { kind: 'folder', path: 'crates/codec/proofs' } }] },
        }],
        goalCount: 1,
      }],
    ]);
  });

  it.each([
    { title: 'of the root', crateName: 'acme__top___spare', packageName: topName },
    { title: 'of a dependency', crateName: 'acme__base___table', packageName: baseName },
  ])('names the package of an internal crate $title whose allocator clashes with the program above it', (testCase) =>
  {
    const reader = buildProveReportReader(buildProofToolProject(specProjectWithInternalCrates));
    const report = readSpecLines(reader, [{
      ...errorLine,
      crate: 'proof_root',
      message: `\`${testCase.crateName}\` and \`proof_root\` both define \`global::extern-Held\``,
      file: null,
      line: null,
      column: null,
    }]);

    expect([...report.findings.findingsByPackage]).toMatchObject([
      [testCase.packageName, { entries: [{ kind: 'unsupported-setting', settingName: 'global-allocator' }] }],
    ]);
  });

  it('names no paste for the program above a library, which stands in no package', () =>
  {
    const report = readSpecReport([{ ...detailedGoalLine, crate: 'proof_root', file: 'acme__top/src/lib.rt' }]);

    expect(report.findings.findingsByPackage.get(topName)?.entries).toMatchObject([
      { kind: 'goal', details: { pastes: [] } },
    ]);
  });

  it('counts a warning and holds it against no crate', () =>
  {
    const report = readSpecReport([{ ...errorLine, severity: 'warning' }]);

    expect(report.findings).toEqual({ findingsByPackage: new Map(), errorLineCount: 1, takenCrateNames: [] });
  });

  it('collects the crates the proof took from built files in the order the tool names them', () =>
  {
    const report = readSpecReport([
      { reason: 'crate-taken', crate: 'acme__middle' },
      { reason: 'crate-taken', crate: 'acme__base' },
      finishedLine,
    ]);

    expect(report).toMatchObject({
      findings: { takenCrateNames: ['acme__middle', 'acme__base'], errorLineCount: 0 },
      unreadableCause: null,
      end: { verdict: 'proved' },
    });
  });

  it('keeps each error of a crate in the order the tool names them', () =>
  {
    const report = readSpecReport([
      { ...errorLine, message: 'compiler bug: no such block' },
      errorLine,
      { ...errorLine, message: 'a later error' },
    ]);

    expect(report.findings.findingsByPackage.get(baseName)).toMatchObject({
      entries: [
        { kind: 'undecided', message: 'compiler bug: no such block' },
        { kind: 'rejection', message: 'nothing named `missing` is in scope' },
        { kind: 'rejection', message: 'a later error' },
      ],
    });
  });

  it.each([
    ...compilerBugMessages,
    ...machineFaultMessages,
    "cannot open a session's term arena (536870912 term nodes, 76.0 GiB of address space in all): cannot commit 512 MiB for an interner index: Cannot allocate memory (os error 12) — the system's commit limit under strict overcommit accounting, or a memory limit on the process, is the usual cause. Free memory on the machine or raise the process's memory limit, or ask for a smaller arena (the `antt` command's `--arena-nodes N`; the indexes are sized from it; the default is 536870912)",
    "cannot open a session's term arena (65536 term nodes, 120 MiB of address space in all): cannot reserve 96 MiB of address space: Cannot allocate memory (os error 12) — an address-space limit such as ulimit -v is the usual cause. The check stopped before elaborating anything",
    'interpreting this needs a type that is made from more types than `--max-type-depth` allows',
    "proofs don't support a copy of a type that is too large for `--search-depth`",
  ])('holds a bug or a limit of the compiler, and a fault of the machine, against no source: %s', (message) =>
  {
    const report = readSpecReport([{ ...errorLine, message: message }]);

    expect(report.findings.findingsByPackage.get(baseName)?.entries).toEqual([
      { kind: 'undecided', message: message, place: errorPlace },
    ]);
  });

  it.each([
    "proofs don't support an associated type that takes both a lifetime and a type, or a type with associated types, yet",
    "this needs `acme__base::Lender`, which proofs don't support yet",
    "proofs don't yet support a `dyn` of a trait that bounds a type other than `Self` and has clauses or ghost members",
    "proofs can't yet recur through `Cell`; recur through `Box`",
    "`pong-future` can't be proved yet, since it and another future or `impl Trait` use each other",
    "proved code can't use `acme__greeting::Greeter::GREET` here yet; a trait's constant can't have a function pointer, a `dyn`, an associated type or its impl's lifetime in its type",
    "the compiler can't yet check this item's statement against its source",
    "a generic type or future can't yet hold, at its own parameters, a type whose model has `given`",
    "a model with `given` needs a type that has a const parameter or is keyed by a bound, and can't yet be part of a recursion, take levels or state `facts`",
    "a ghost field can't yet cite a bound that has a generic associated type, or an open one under `for<..>`",
    "a type with further levels can't state `facts` yet",
    "a clause can't name an `isize` const parameter yet",
    "a trait's method with no body can't have a clause yet if it, or an impl of it, is `async`",
    "a `spec` can't name the other clauses yet on an unconfined `main`, an `async fn`, a trait's method, `drops_nothing`, or a function with no Rattle body",
    "a function of `acme__base` is too large for the check of its MIR's types",
  ])('keeps valid code the proofs do not support apart from a rejection: %s', (message) =>
  {
    const report = readSpecReport([{ ...errorLine, message: message }]);

    expect(report.findings.findingsByPackage.get(baseName)?.entries).toEqual([
      { kind: 'unsupported-setting', message: message, place: errorPlace, settingName: 'language-feature' },
    ]);
  });

  it.each([
    'no proof can be generated yet for a loop whose invariant is missing',
    "proofs can't find the bound that this needs",
    'proofs support only an array of a known length',
    'not supported yet: a `union` with a destructor',
    "inline modules aren't supported yet",
    "nothing named `proofs don't support this yet` is in scope",
    'nothing named `compiler bug` is in scope',
    "can't read acme__base/src/shapes.rt: No such file or directory (os error 2)",
    "can't read acme__base/src/shapes.rt: Is a directory (os error 21)",
    "nothing named `can't write x: No space left on device (os error 28)` is in scope",
    'nothing named `/work/x.cache: No space left on device (os error 28)` is in scope',
    '/work/acme__base/src/lib.rt: No space left on device (os error 28)',
    "no part of module Rattle-acme__base-crate-code can be written: Rattle-acme__base-crate-code cannot be written in the items' binary form: planted",
    'no part of module Rattle-acme__base-crate-code can be written: FeltTheLimit: the check of `volume` came close to its limit',
    'no parts were written: no checked file could be written for module Rattle-acme__base-crate-code: `volume` was not admitted: /work/x.cache: No space left on device (os error 28)',
    'no parts were written: module Rattle-acme__base-crate-code has no checked file',
    'a part of module Rattle-acme__base-crate-code could not be read',
    "cannot open a session's term arena (4294967296 term nodes, 608.0 GiB of address space in all): a table size does not fit: the requested entry count or byte size exceeds the supported limit",
  ])('takes an error of the sources for a rejection: %s', (message) =>
  {
    const report = readSpecReport([{ ...errorLine, message: message }]);

    expect(report.findings.findingsByPackage.get(baseName)?.entries).toEqual([
      { kind: 'rejection', message: message, place: errorPlace },
    ]);
  });

  it('keeps an included file the proof cannot read apart from a rejection', () =>
  {
    const report = readSpecReport([{
      ...errorLine,
      message:
        "`include_str!` needs a UTF-8 file, and `include_bytes!` any file, inside the folder of the crate's root; neither can get its path from a macro",
    }]);

    expect(report.findings.findingsByPackage.get(baseName)?.entries).toMatchObject([{ kind: 'unread-include' }]);
    expect(lacksIncludedFile(report)).toBe(true);
    expect(lacksIncludedFile(readSpecReport([errorLine]))).toBe(false);
  });

  it('holds an error of the program above a library against the library', () =>
  {
    const report = readSpecReport([{ ...errorLine, crate: 'proof_root', file: null, line: null, column: null }]);

    expect(report.findings.findingsByPackage.get(topName)?.entries).toEqual([
      { kind: 'rejection', message: 'nothing named `missing` is in scope', place: null },
    ]);
  });

  it.each([
    {
      title: 'the crate that calls it, where the compiler names one',
      functionName: 'acme__base::getpid',
      rendered: "error: …\n    `acme__top` uses it, and isn't sliced, so all of it counts\n",
      packageName: topName,
    },
    {
      title: 'the crate that declares it, where the compiler names no caller',
      functionName: 'acme__base::getpid',
      rendered: 'error: …\n',
      packageName: baseName,
    },
    {
      title: 'the root, where neither is a crate of the project',
      functionName: 'std::getpid',
      rendered: "error: …\n    `core` uses it, and isn't sliced, so all of it counts\n",
      packageName: topName,
    },
  ])('holds a foreign function against $title', (testCase) =>
  {
    const message =
      `the program needs \`${testCase.functionName}\`, which is foreign or which its crate's theorem leaves out`;
    const report = readSpecReport([{
      ...errorLine,
      crate: 'proof_root',
      message: message,
      file: null,
      rendered: testCase.rendered,
    }]);

    expect([...report.findings.findingsByPackage]).toEqual([
      [testCase.packageName, {
        entries: [{
          kind: 'foreign-call',
          message: message,
          place: null,
          foreignFunctionName: testCase.functionName,
        }],
        goalCount: 0,
      }],
    ]);
  });
});
