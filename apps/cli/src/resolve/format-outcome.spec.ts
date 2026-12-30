import { describe, expect, it } from 'vitest';

import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { SourceFile } from '@rattlebell/proof-system/package/sources';

import type { FileWrite, FormatResult, FormatResultProject } from './format-outcome.ts';

import { buildProjectFormatResult, getFormatExitStatus, joinFormatAnswers } from './format-outcome.ts';

const toBytes = (text: string): Uint8Array =>
{
  return new TextEncoder().encode(text);
};

const toSourceFile = (path: string, language: SourceLanguage): SourceFile =>
{
  return { path: path, language: language, content: toBytes(`text of ${path}`) };
};

const looseFile = toSourceFile('b.rt', 'rattle');
const files = [
  toSourceFile('a.rt', 'rattle'),
  looseFile,
  toSourceFile('c.rt', 'rattle'),
  toSourceFile('d.antt', 'antt'),
];

const joined = joinFormatAnswers(files, [
  { kind: 'formatted', content: toBytes('text of a.rt') },
  { kind: 'formatted', content: toBytes('other') },
  { kind: 'rejected', message: 'expected `;`', place: { line: 3, column: 1 } },
  { kind: 'unsupported', message: 'unknown fixities' },
]);

const rejectedRow = { kind: 'rejected', path: 'c.rt', message: 'expected `;`', place: { line: 3, column: 1 } };

describe('joinFormatAnswers', () =>
{
  it('joins each answer with its path, and leaves out a file whose bytes stay', () =>
  {
    expect(joined).toEqual({
      changes: [{ ...looseFile, formattedContent: toBytes('other') }],
      rejected: [rejectedRow],
      skipped: [{ path: 'd.antt', message: 'unknown fixities' }],
    });
  });

  it('throws where an answer is missing', () =>
  {
    expect(() => joinFormatAnswers(files, [])).toThrow('0 answers for 4 files');
  });
});

describe('buildProjectFormatResult', () =>
{
  const params = { projectFolder: '/project', isCheck: false, hasProofKit: true, fileCount: 4, joined: joined };

  it.each([
    { before: '  one', after: 'one', line: 1 },
    { before: 'one\n  two\n', after: 'one\ntwo\n', line: 2 },
    { before: '🍏\r\nℕ\r\n  three', after: '🍏\r\nℕ\r\nthree', line: 3 },
    { before: 'one\ntwo', after: 'one\ntwo\n', line: 2 },
    { before: 'one\ntwo\n', after: 'one\n', line: 2 },
    { before: 'one\ntwo\n', after: 'one\ntwo\nthree', line: 2 },
    { before: '', after: 'one\n', line: 1 },
    { before: 'one\r\ntwo', after: 'one\ntwo', line: 1 },
  ])('links the first line that differs in the original $before', ({ before, after, line }) =>
  {
    const file = { ...looseFile, content: toBytes(before) };
    const changes = joinFormatAnswers([file], [{ kind: 'formatted', content: toBytes(after) }]);
    const result = buildProjectFormatResult({ ...params, isCheck: true, fileCount: 1, joined: changes, writes: [] });

    expect(result.firstDifferences).toEqual([{ path: file.path, line: line }]);
    expect(result.changed).toEqual([file.path]);
  });

  it.each<{ title: string; writes: FileWrite[]; changed: string[]; }>([
    { title: 'a file it wrote as changed', writes: [{ path: 'b.rt', outcome: 'written' }], changed: ['b.rt'] },
    { title: 'a file a check would write as changed', writes: [], changed: ['b.rt'] },
    {
      title: 'a file another writer formatted nowhere',
      writes: [{ path: 'b.rt', outcome: 'formatted-meanwhile' }],
      changed: [],
    },
  ])('lists $title', (testCase) =>
  {
    expect(buildProjectFormatResult({ ...params, writes: testCase.writes })).toMatchObject({
      changed: testCase.changed,
      failed: [rejectedRow],
    });
  });

  it('lists a file that changed meanwhile as failed and not as changed, in the order of the paths', () =>
  {
    expect(
      buildProjectFormatResult({ ...params, writes: [{ path: 'b.rt', outcome: 'changed-meanwhile' }] }),
    ).toEqual({
      source: 'project',
      projectFolder: '/project',
      isCheck: false,
      fileCount: 4,
      changed: [],
      failed: [{ kind: 'changed-meanwhile', path: 'b.rt' }, rejectedRow],
      skipped: [{ path: 'd.antt', message: 'unknown fixities' }],
      hasProofKit: true,
    });
  });
});

describe('getFormatExitStatus', () =>
{
  const clean: FormatResultProject = {
    source: 'project',
    projectFolder: '/project',
    isCheck: false,
    fileCount: 4,
    changed: [],
    failed: [],
    skipped: [],
    hasProofKit: true,
  };
  const checked = { ...clean, isCheck: true };
  const skipped = [{ path: 'd.antt', message: 'unknown fixities' }];
  const failed = [{ kind: 'changed-meanwhile' as const, path: 'b.rt' }];
  const text = { source: 'stdin' as const, isCheck: false, isChanged: true, text: 'a' };

  it.each<{ title: string; result: FormatResult; status: number; }>([
    { title: 'files were formatted', result: { ...clean, changed: ['b.rt'] }, status: 0 },
    { title: 'a check finds nothing', result: checked, status: 0 },
    { title: 'a check finds a difference', result: { ...checked, changed: ['b.rt'], skipped: skipped }, status: 2 },
    {
      title: 'a check finds a difference and a refusal',
      result: { ...checked, changed: ['a.rt'], failed: failed },
      status: 1,
    },
    { title: 'a file failed', result: { ...clean, changed: ['a.rt'], failed: failed }, status: 1 },
    { title: 'a file was skipped alone', result: { ...checked, skipped: skipped }, status: 0 },
    { title: 'a text changed', result: text, status: 0 },
    { title: 'a check of a text finds a difference', result: { ...text, isCheck: true }, status: 2 },
    { title: 'a check of a text finds nothing', result: { ...text, isCheck: true, isChanged: false }, status: 0 },
  ])('answers $status where $title', (testCase) =>
  {
    expect(getFormatExitStatus(testCase.result)).toBe(testCase.status);
  });
});
