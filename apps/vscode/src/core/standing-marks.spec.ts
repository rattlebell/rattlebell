import type { BellErrorCode } from '@rattlebell/contract/errors';

import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { describe, expect, it } from 'vitest';

import type { EntryJudgment, EntryMark } from './entry-judgment.ts';
import type { ManifestEntry } from './manifest-text.ts';
import type { MarkedEntry } from './standing-marks.ts';

import { judgeSpecEntry } from './judged-entries.fixtures.ts';
import { readManifestText } from './manifest-text.ts';
import { findStandingMarks } from './standing-marks.ts';

const readSpecEntry = (text: string): ManifestEntry =>
{
  const entry = readManifestText(text).entries[0];

  if (entry === undefined)
  {
    throw new Error(`The text holds no entry: ${text}`);
  }

  return entry;
};

const buildFailure = (code: BellErrorCode): EntryJudgment =>
{
  return {
    kind: 'unjudged',
    reason: { kind: 'registry-failed', error: { code: code, message: 'It failed.', fix: 'Try again.' } },
  };
};

const entry = readSpecEntry('{ "dependencies": { "acme__http": "^1.0.0" } }');
const lastMarks: EntryMark[] = [{ kind: 'takes-nothing', heldBack: null }];
const lastEntries: MarkedEntry[] = [{ entry: entry, marks: lastMarks }];

describe('findStandingMarks', () =>
{
  it('takes the marks of an answer in place of the last ones, and asks for no other draw', () =>
  {
    const judgment = judgeSpecEntry({ range: '^1.0.0', versions: [{ version: '1.0.0' }, { version: '2.0.0' }] });

    expect(findStandingMarks({ judged: [{ entry: entry, judgment: judgment }], lastEntries: lastEntries })).toEqual({
      entries: [{ entry: entry, marks: [{ kind: 'newer', version: '2.0.0' }] }],
      isRedrawDue: false,
    });
  });

  it.each(['registry-unreachable', 'internal', 'rate-limited'] as const)(
    'keeps the marks of an entry that moved, at its present place, while the registry fails with %s',
    (code) =>
    {
      const moved = readSpecEntry('{ "name": "acme__app", "dependencies": { "acme__http": "^1.0.0" } }');

      expect(moved.valueSpan).not.toEqual(entry.valueSpan);
      expect(findStandingMarks({ judged: [{ entry: moved, judgment: buildFailure(code) }], lastEntries: lastEntries }))
        .toEqual({ entries: [{ entry: moved, marks: lastMarks }], isRedrawDue: true });
    },
  );

  it.each([
    { change: 'list', text: '{ "overrides": { "acme__http": "^1.0.0" } }' },
    { change: 'name', text: '{ "dependencies": { "acme__json": "^1.0.0" } }' },
    { change: 'value', text: '{ "dependencies": { "acme__http": "^2.0.0" } }' },
  ])('keeps no mark of an entry with another $change', ({ text }) =>
  {
    const changed = readSpecEntry(text);
    const judged = [{ entry: changed, judgment: buildFailure('registry-unreachable') }];

    expect(findStandingMarks({ judged: judged, lastEntries: lastEntries })).toEqual({
      entries: [{ entry: changed, marks: [] }],
      isRedrawDue: true,
    });
  });

  it.each<{ name: string; judgment: EntryJudgment; }>([
    { name: 'an unknown package', judgment: buildFailure('not-found') },
    { name: 'lookups that are off', judgment: { kind: 'unjudged', reason: { kind: 'lookups-off' } } },
    {
      name: 'a compiler the registry does not list',
      judgment: { kind: 'unjudged', reason: { kind: 'compiler-not-listed', pin: SPEC_PIN } },
    },
    { name: 'a path', judgment: { kind: 'unjudged', reason: { kind: 'path' } } },
  ])('keeps no mark and asks for no other draw for $name', ({ judgment }) =>
  {
    expect(findStandingMarks({ judged: [{ entry: entry, judgment: judgment }], lastEntries: lastEntries })).toEqual({
      entries: [{ entry: entry, marks: [] }],
      isRedrawDue: false,
    });
  });
});
