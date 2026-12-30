import { describe, expect, it } from 'vitest';

import { coverageCommandJsonDocumentSchema, getDocsCoverageExitStatus } from './coverage-command.ts';
import { specCompiler } from './package-document.fixtures.ts';

const place = { path: 'src/lib.rt', line: 4, column: 1 };
const gap = { path: 'app::scale', compilerPath: 'app::scale', place: place, reason: 'no-clauses' };
const partial = { ...gap, path: 'app::width', compilerPath: 'app::width', reason: 'incomplete' };
const counts = { total: 3, withClauses: 1, withoutClauses: 1, incomplete: 1 };
const report = {
  origin: 'project-build',
  path: null,
  name: 'app',
  version: '1.0.0',
  compiler: specCompiler,
  coverage: counts,
  gaps: [gap, partial],
};

describe('coverageCommandJsonDocumentSchema', () =>
{
  it.each([
    { fields: {}, status: 0 },
    { fields: { projectFolder: '/project', failOnMissing: true, sarifFile: '/reports/coverage.sarif' }, status: 2 },
    { fields: { origin: 'registry', path: 'app', failOnMissing: true }, status: 2 },
    {
      fields: {
        origin: 'version-build',
        gaps: [partial],
        failOnMissing: true,
        coverage: { ...counts, total: 2, withoutClauses: 0 },
      },
      status: 3,
    },
    {
      fields: {
        gaps: [],
        failOnMissing: true,
        coverage: { total: 0, withClauses: 0, withoutClauses: 0, incomplete: 0 },
      },
      status: 3,
    },
    {
      fields: {
        gaps: [],
        failOnMissing: true,
        coverage: { total: 1, withClauses: 1, withoutClauses: 0, incomplete: 0 },
      },
      status: 0,
    },
  ])('keeps a complete report and its exit status $status', ({ fields, status }) =>
  {
    const document = { ok: true, result: { ...report, ...fields } };
    const read = coverageCommandJsonDocumentSchema.parse(document);

    expect(read).toEqual(document);
    expect(read.ok && getDocsCoverageExitStatus(read.result)).toBe(status);
  });

  it.each([
    { coverage: { ...counts, withClauses: -1 } },
    { coverage: { ...counts, total: 4 } },
    { coverage: { ...counts, total: 2, withoutClauses: 0 } },
    { gaps: [gap] },
    { gaps: [gap, gap] },
    { gaps: [gap, { ...partial, place: { ...place, column: 0 } }] },
    { gaps: [gap, { ...partial, reason: 'unproved' }] },
    { origin: 'registry', projectFolder: '/project' },
    { origin: 'version-build', projectFolder: '/project' },
    { projectFolder: '' },
  ])('rejects a partial or inconsistent report %j', (fields) =>
  {
    const read = coverageCommandJsonDocumentSchema.safeParse({ ok: true, result: { ...report, ...fields } });

    expect(read.success).toBe(false);
  });
});
