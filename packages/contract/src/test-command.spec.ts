import { describe, expect, it } from 'vitest';

import { testCommandJsonDocumentSchema } from './test-command.ts';

const selection = { name: 'acme__app', target: null, nameFilter: null, durationMs: 42 };
const library = { target: { kind: 'library' }, name: 'tests::rounds' };
const internal = { target: { kind: 'internal-crate', name: 'codec' }, name: 'tests::rounds' };
const example = { target: { kind: 'documentation' }, name: 'src/lib.rt - halve (line 4)' };
const listing = {
  ...selection,
  listed: true,
  tests: [
    library,
    internal,
    example,
    { target: { kind: 'test-file', name: 'Upper-Case' }, name: 'smoke' },
    { target: { kind: 'program', name: '2048' }, name: 'smoke' },
  ],
};
const failure = {
  crateName: selection.name,
  place: { path: 'crates/codec/src/lib.rt', line: 12, column: 3 },
  message: 'assertion failed',
  printedText: 'before the panic\n',
};
const run = {
  ...selection,
  proof: null,
  counts: { passed: 1, failed: 1, leftOut: 1 },
  tests: [
    { ...library, outcome: 'passed' },
    { ...internal, outcome: 'failed', failure: failure },
    { ...example, outcome: 'left-out', reason: null },
  ],
};
const empty = {
  ...selection,
  proof: null,
  counts: { passed: 0, failed: 0, leftOut: 0 },
  tests: [],
};

describe('testCommandJsonDocumentSchema', () =>
{
  it.each([
    { title: 'every kind of target', result: listing },
    {
      title: 'a list in the library shard with an internal crate',
      result: {
        ...listing,
        tests: [library, internal],
        shard: { index: 1, count: 3, totalCount: 3, targets: [library.target] },
      },
    },
    {
      title: 'a shard without targets',
      result: { ...empty, shard: { index: 3, count: 4, totalCount: 2, targets: [] } },
    },
    { title: 'a failure in an internal crate', result: run },
    {
      title: 'a run that stops after a failed target',
      result: { ...run, failFast: true, counts: { ...run.counts, leftOut: 0 }, tests: run.tests.slice(0, 2) },
    },
    {
      title: 'a run with a JUnit report',
      result: { ...run, projectFolder: '/app', junitFile: '/work/reports/tests.xml' },
    },
    { title: 'a list with no match', result: { ...listing, tests: [] } },
    { title: 'a run with no match', result: empty },
    { title: 'a run that failed for being empty', result: { ...empty, emptyRunFailed: true } },
    {
      title: 'the same full name in two libraries',
      result: {
        ...listing,
        tests: [library, internal],
        target: library.target,
        nameFilter: library.name,
        exact: true,
        ignoredOnly: true,
      },
    },
    {
      title: 'an earlier proof',
      result: {
        ...run,
        proof: {
          provedBy: 'bell check',
          packages: [{
            name: selection.name,
            version: '1.2.3',
            answer: { state: 'accepted', cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } } },
          }],
        },
      },
    },
  ])('reads $title', ({ result }) =>
  {
    const document = { ok: true, result: result, asOf: '2026-03-16T12:01:00.000Z' };

    expect(testCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('keeps the cause and fix when a build failed before the tests', () =>
  {
    const error = { code: 'build-failed', message: 'The compiler rejected the sources.', fix: 'Run bell build.' };

    expect(testCommandJsonDocumentSchema.parse({ ok: false, error: error })).toEqual({ ok: false, error: error });
  });

  it.each([
    { title: 'a shard past the last', result: { ...empty, shard: { index: 2, count: 1, totalCount: 1, targets: [] } } },
    {
      title: 'a shard with no number',
      result: { ...empty, shard: { index: 0, count: 2, totalCount: 1, targets: [] } },
    },
    {
      title: 'a shard missing a target',
      result: { ...empty, shard: { index: 1, count: 2, totalCount: 3, targets: [library.target] } },
    },
    {
      title: 'a shard with a repeated target',
      result: { ...empty, shard: { index: 1, count: 2, totalCount: 3, targets: [library.target, library.target] } },
    },
    {
      title: 'a list from another shard',
      result: { ...listing, tests: [example], shard: { index: 1, count: 2, totalCount: 2, targets: [library.target] } },
    },
    {
      title: 'a target chosen beside a shard',
      result: {
        ...empty,
        target: library.target,
        shard: { index: 1, count: 2, totalCount: 2, targets: [library.target] },
      },
    },
    { title: 'a JUnit file for a listing', result: { ...listing, junitFile: '/reports/tests.xml' } },
    { title: 'an empty JUnit file name', result: { ...run, junitFile: '' } },
    { title: 'an outcome in a list', result: { ...listing, tests: run.tests } },
    { title: 'fail-fast in a list', result: { ...listing, failFast: true } },
    { title: 'a false fail-fast marker', result: { ...run, failFast: false } },
    { title: 'counts in a list', result: { ...listing, counts: run.counts } },
    { title: 'a proof in a list', result: { ...listing, proof: null } },
    { title: 'an internal crate chosen alone', result: { ...run, target: internal.target } },
    { title: 'an unknown target', result: { ...empty, target: { kind: 'unknown' } } },
    { title: 'a program without its name', result: { ...empty, target: { kind: 'program' } } },
    {
      title: 'a failed test without the failure',
      result: { ...run, counts: { passed: 0, failed: 1, leftOut: 0 }, tests: [{ ...library, outcome: 'failed' }] },
    },
    { title: 'a claim that the run was empty', result: { ...run, emptyRunFailed: true } },
    {
      title: 'the right number of tests in the wrong counts',
      result: { ...run, counts: { passed: 2, failed: 0, leftOut: 1 } },
    },
    { title: 'a run mistaken for a list', result: { ...empty, listed: true } },
  ])('refuses $title', ({ result }) =>
  {
    expect(testCommandJsonDocumentSchema.safeParse({ ok: true, result: result }).success).toBe(false);
  });
});
