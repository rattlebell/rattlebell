import { describe, expect, it } from 'vitest';

import type { FormatResult, FormatResultProject } from './format-command.ts';

import { formatCommandJsonDocumentSchema, formatResultSchema, getFormatExitStatus } from './format-command.ts';

const project = {
  source: 'project',
  projectFolder: '/work/app',
  isCheck: true,
  fileCount: 4,
  changed: ['src/lib.rt'],
  firstDifferences: [{ path: 'src/lib.rt', line: 2 }],
  failed: [{ kind: 'rejected', path: 'src/part.rs', message: 'expected a name', place: { line: 5, column: 8 } }],
  skipped: [{ path: 'proofs/Lib.antt', message: 'unknown fixity' }],
  hasProofKit: false,
};
const text = { source: 'stdin', isCheck: false, text: '\ufeff// λ\r\n', isChanged: true };

describe('the result of bell fmt', () =>
{
  it('keeps the first changed lines, patch and errors beside the skipped files', () =>
  {
    const document = { ok: true, result: { ...project, diff: '--- a/src/lib.rt\n+++ b/src/lib.rt\n' } };

    expect(formatCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads an earlier result without a project folder or positions', () =>
  {
    const { source, isCheck, fileCount, changed, failed, skipped, hasProofKit } = project;
    const earlier = { source, isCheck, fileCount, changed, failed, skipped, hasProofKit };

    expect(formatResultSchema.parse(earlier)).toEqual(earlier);
  });

  it('distinguishes a concurrent edit from rejected text without a position', () =>
  {
    const result = {
      ...project,
      isCheck: false,
      firstDifferences: undefined,
      failed: [
        { kind: 'changed-meanwhile', path: 'src/app.rt' },
        { kind: 'rejected', path: 'src/part.rs', message: 'mixed line ends', place: null },
      ],
    };

    expect(formatResultSchema.parse(result)).toEqual(result);
  });

  it.each([text, { ...text, text: '', isChanged: false }, { ...text, isCheck: true, diff: 'a patch\n' }])(
    'preserves the exact formatted text from stdin',
    (result) =>
    {
      const document = { ok: true, result: result };

      expect(formatCommandJsonDocumentSchema.parse(document)).toEqual(document);
    },
  );

  it('distinguishes a refusal from an empty formatted text', () =>
  {
    const document = { ok: false, error: { code: 'format-failed', message: 'Expected a name.', fix: 'Add a name.' } };

    expect(formatCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it.each([
    { ...project, fileCount: 2 },
    { ...project, firstDifferences: [] },
    { ...project, firstDifferences: [{ path: 'wrong.rt', line: 1 }] },
    { ...project, firstDifferences: [{ path: 'src/lib.rt', line: 0 }] },
    { ...project, isCheck: false },
    { ...project, failed: [{ kind: 'rejected', path: 'src/app.rt', message: 'syntax error' }] },
    { ...text, text: undefined },
    { ...text, diff: 'patch' },
    { ...text, source: 'project' },
  ])('refuses incomplete or contradictory results %#', (result) =>
  {
    expect(formatResultSchema.safeParse(result).success).toBe(false);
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
