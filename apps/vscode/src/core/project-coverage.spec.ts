import { coverageCommandJsonDocumentSchema } from '@rattlebell/contract/coverage-command';
import { specCompiler } from '@rattlebell/contract/package-document.fixtures';
import { describe, expect, it } from 'vitest';

import { describeCoverage } from './project-coverage.ts';

const place = { path: 'src/lib.rt', line: 6, column: 3 };
const local = { path: 'app::width', compilerPath: 'app::width', reason: 'no-clauses', place: place };
const partial = {
  ...local,
  path: 'app::Shape::area',
  compilerPath: 'app::Shape::area',
  reason: 'incomplete',
  place: { ...place, line: 10 },
};

const findings = (withClauses: number, ...gaps: (typeof local)[]) =>
{
  const incomplete = gaps.filter((gap) => gap.reason === 'incomplete').length;
  const document = coverageCommandJsonDocumentSchema.parse({
    ok: true,
    result: {
      origin: 'project-build',
      path: null,
      projectFolder: '/work',
      name: 'app',
      version: '1.0.0',
      compiler: specCompiler,
      coverage: {
        total: gaps.length + withClauses,
        withClauses: withClauses,
        withoutClauses: gaps.length - incomplete,
        incomplete: incomplete,
      },
      gaps: gaps,
    },
  });

  if (!document.ok)
  {
    throw new Error(document.error.message);
  }

  return describeCoverage(document.result);
};

describe('describeCoverage', () =>
{
  it('shows separate warnings for an absent clause and unreadable inheritance', () =>
  {
    expect(findings(1, local, partial)).toEqual([
      { code: 'missing-contract', message: 'app::width has no contract clauses.', isError: false, place: place },
      {
        code: 'incomplete-contract',
        message: 'The compiler could not read the whole contract of app::Shape::area.',
        isError: false,
        place: partial.place,
      },
    ]);
  });

  it('distinguishes no gaps from no public functions', () =>
  {
    expect(findings(2)).toEqual([]);
    expect(findings(0)).toMatchObject([{ code: 'no-public-functions', place: null, isError: false }]);
  });

  it('leaves a declaration outside the project in Output', () =>
  {
    const outside = { ...local, place: { ...place, path: '../lib.rt' } };

    expect(findings(0, outside)).toMatchObject([{ code: 'missing-contract', place: null }]);
  });
});
