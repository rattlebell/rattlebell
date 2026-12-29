import type { LineFields } from './contracts-lines.fixtures.ts';

import { describe, expect, it } from 'vitest';

import {
  buildClause,
  buildCrateLine,
  buildFinishedLine,
  buildFunctionLine,
  buildPlace,
} from './contracts-lines.fixtures.ts';
import { buildFunctionsReportReader, readFunctionsOutcome } from './function-report.ts';
import { buildSpecToolRun, specProjectWithInternalCrates } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

// A crate and its function size.
const buildCrateLines = (crateName: string, clauses: LineFields[] = []): LineFields[] =>
{
  return [
    buildCrateLine(crateName),
    buildFunctionLine('size', {
      path: `${crateName}::size`,
      at: buildPlace(2, `${crateName}/src/lib.rt`),
      clauses: clauses,
    }),
  ];
};

describe('readFunctionsOutcome', () =>
{
  it('answers a function of an internal crate for its package, with its places as they stand there', () =>
  {
    const reader = buildFunctionsReportReader(buildToolProject(specProjectWithInternalCrates));
    const codecClause = buildClause({ at: buildPlace(1, 'acme__top___codec/src/lib.rt') });
    const run = buildSpecToolRun({
      reader: reader,
      lines: [
        ...buildCrateLines('acme__base___table'),
        ...buildCrateLines('acme__top___codec', [codecClause]),
        ...buildCrateLines('acme__top', [codecClause]),
        buildFinishedLine({ functions: 3 }),
      ],
      end: null,
    });

    expect(readFunctionsOutcome(run)).toMatchObject({
      success: true,
      value: {
        kind: 'loaded',
        functions: [
          { crateName: 'acme__base', path: 'acme__base___table::size', place: { path: 'crates/table/src/lib.rt' } },
          {
            crateName: 'acme__top',
            path: 'acme__top___codec::size',
            place: { path: 'crates/codec/src/lib.rt' },
            clauses: [{ place: { path: 'crates/codec/src/lib.rt' } }],
          },
          {
            crateName: 'acme__top',
            path: 'acme__top::size',
            place: { path: 'src/lib.rt' },
            clauses: [{ place: { path: 'crates/codec/src/lib.rt' } }],
          },
        ],
      },
    });
  });
});
