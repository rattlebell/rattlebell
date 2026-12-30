import type { ListedTest } from '@rattlebell/contract/test-command';

import { internalCrateFolderNameSchema, programNameSchema, testFileNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import type { TestProfile } from './test-plan.ts';

import { describeTestCase, matchTestAnswers } from './test-answers.ts';
import { groupProjectTests, planTestCalls, testCaseIdOf } from './test-plan.ts';

const projectId = 'file:///project';
const library: ListedTest = { target: { kind: 'library' }, name: 'tests::rounds' };
const internal: ListedTest = {
  target: { kind: 'internal-crate', name: internalCrateFolderNameSchema.parse('codec') },
  name: library.name,
};
const other: ListedTest = { ...internal, name: 'tests::rounds_again' };
const program: ListedTest = { target: { kind: 'program', name: programNameSchema.parse('serve') }, name: 'smoke' };
const file: ListedTest = { target: { kind: 'test-file', name: testFileNameSchema.parse('serve') }, name: 'smoke' };
const example: ListedTest = { target: { kind: 'documentation' }, name: 'src/lib.rt - halve (line 4)' };
const tests = [library, internal, other, program, file, example];
const groups = groupProjectTests(tests);
const plan = (include?: string[], exclude: string[] = [], profile: TestProfile = 'default'): string[][] =>
{
  const calls = planTestCalls({
    projectId: projectId,
    groups: groups,
    include: include === undefined ? undefined : new Set(include),
    exclude: new Set(exclude),
    profile: profile,
  });

  return calls.map((call) => call.args);
};

describe('groupProjectTests', () =>
{
  it('shows as one choice the functions that --lib --exact can only run together', () =>
  {
    expect(groups.map((group) => group.label)).toEqual([
      'Library and internal crates',
      'Program serve',
      'Test file serve',
      'Documentation',
    ]);
    expect(groups[0]?.cases).toMatchObject([
      { name: library.name, tests: [library, internal] },
      { name: other.name, tests: [other] },
    ]);
    expect(testCaseIdOf(program)).not.toBe(testCaseIdOf(file));
  });
});

describe('matchTestAnswers', () =>
{
  const cases = groupProjectTests([library, internal, other]).flatMap((group) => group.cases);

  it('keeps the origins and each reason when a shared name covers several tests', () =>
  {
    expect(cases.map(describeTestCase)).toEqual(['library, crates/codec', 'crates/codec']);
    expect(matchTestAnswers(cases, [
      { ...other, outcome: 'left-out', reason: 'Unsupported' },
      { ...internal, outcome: 'left-out', reason: null },
      { ...library, outcome: 'passed' },
    ])).toEqual([
      { id: testCaseIdOf(library), passed: true, reasons: ['Ignored'], failures: [] },
      { id: testCaseIdOf(other), passed: false, reasons: ['Unsupported'], failures: [] },
    ]);
  });

  it.each([
    { title: 'missing', answers: [library, other] },
    { title: 'extra', answers: [...tests] },
    { title: 'replaced', answers: [library, library, other] },
    { title: 'renamed', answers: [library, internal, { ...other, name: 'changed' }] },
  ])('refuses to assign the result where a test is $title', ({ answers }) =>
  {
    expect(() => matchTestAnswers(cases, answers.map((test) => ({ ...test, outcome: 'passed' })))).toThrow('Refresh');
  });
});

describe('planTestCalls', () =>
{
  it('runs a whole project once, also when a child is selected too', () =>
  {
    expect(plan()).toEqual([[]]);
    expect(plan([projectId, testCaseIdOf(program)])).toEqual([[]]);
    expect(plan([projectId], [projectId])).toEqual([]);
  });

  it('keeps release mode on the selected targets, exact names and documentation filters', () =>
  {
    const release = (include?: string[], exclude: string[] = []) => plan(include, exclude, 'release');

    expect(release()).toEqual([['--release']]);
    expect(release([testCaseIdOf(program), testCaseIdOf(example)])).toEqual([
      ['--bin', 'serve', '--release', '--exact', '--', program.name],
      ['--doc', '--release', '--', example.name],
    ]);
    expect(release(undefined, [testCaseIdOf(other), 'program:serve'])).toEqual([
      ['--lib', '--release', '--exact', '--', library.name],
      ['--test', 'serve', '--release'],
      ['--doc', '--release'],
    ]);
    expect(release([projectId], [projectId])).toEqual([]);
    expect(plan()).toEqual([[]]);
  });

  it('includes ignored functions on request without changing the next default run', () =>
  {
    expect(plan(undefined, [], 'include-ignored')).toEqual([['--include-ignored']]);
    expect(plan([projectId], [], 'include-ignored')).toEqual([['--include-ignored']]);
    expect(plan()).toEqual([[]]);
  });

  it('keeps target, name and exclusions when including ignored tests', () =>
  {
    expect(plan([testCaseIdOf(library), testCaseIdOf(internal)], [], 'include-ignored')).toEqual([
      ['--lib', '--include-ignored', '--exact', '--', library.name],
    ]);
    expect(plan([testCaseIdOf(program), testCaseIdOf(file)], [], 'include-ignored')).toEqual([
      ['--bin', 'serve', '--include-ignored', '--exact', '--', program.name],
      ['--test', 'serve', '--include-ignored', '--exact', '--', file.name],
    ]);
    expect(plan(undefined, [testCaseIdOf(library), 'program:serve'], 'include-ignored')).toEqual([
      ['--lib', '--include-ignored', '--exact', '--', other.name],
      ['--test', 'serve', '--include-ignored'],
      ['--doc'],
    ]);
    expect(plan([projectId], [projectId], 'include-ignored')).toEqual([]);
  });

  it('never gives --include-ignored to the documentation runner', () =>
  {
    expect(plan(['documentation'], [], 'include-ignored')).toEqual([['--doc']]);
    expect(plan([testCaseIdOf(example)], [], 'include-ignored')).toEqual([['--doc', '--', example.name]]);
  });

  it('never promotes a single selection to the whole group', () =>
  {
    expect(plan([testCaseIdOf(library), testCaseIdOf(internal)])).toEqual([
      ['--lib', '--exact', '--', library.name],
    ]);
    expect(plan([testCaseIdOf(file)])).toEqual([['--test', 'serve', '--exact', '--', file.name]]);
    expect(plan([testCaseIdOf(program)])).toEqual([['--bin', 'serve', '--exact', '--', program.name]]);
    expect(plan([testCaseIdOf(example)])).toEqual([['--doc', '--', example.name]]);
  });

  it('respects exclusions in whole projects and individual targets', () =>
  {
    expect(plan(undefined, [testCaseIdOf(other), 'program:serve'])).toEqual([
      ['--lib', '--exact', '--', library.name],
      ['--test', 'serve'],
      ['--doc'],
    ]);
    expect(plan(['library', testCaseIdOf(other)], [testCaseIdOf(library)])).toEqual([
      ['--lib', '--exact', '--', other.name],
    ]);
    expect(plan([testCaseIdOf(library)], ['library'])).toEqual([]);
  });

  it('starts nothing for an empty selection or a folder with no tests', () =>
  {
    expect(plan([])).toEqual([]);
    expect(plan(['other folder'])).toEqual([]);
    expect(planTestCalls({ projectId: projectId, groups: [], include: undefined, exclude: new Set() })).toEqual([]);
  });

  it('refuses a filter that would also run an unselected example', () =>
  {
    const examples = [example, { ...example, name: `crates/codec/${example.name}` }];
    const selection = {
      projectId: projectId,
      groups: groupProjectTests(examples),
      include: new Set([testCaseIdOf(example)]),
      exclude: new Set<string>(),
    };

    expect(() => planTestCalls(selection)).toThrow('another example');
    expect(planTestCalls({ ...selection, include: undefined })).toMatchObject([{ args: [] }]);
  });
});
