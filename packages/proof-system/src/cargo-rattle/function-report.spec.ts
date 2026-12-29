import type { SpecLine } from './spec-project.fixtures.ts';

import { describe, expect, it } from 'vitest';

import { buildFunctionsReportReader, readFunctionsOutcome } from './function-report.ts';
import { buildSpecToolRun, specProjectWithInternalCrates } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const buildCrateLines = (crateName: string, clausePlace: object | null = null): SpecLine[] =>
{
  return [
    { reason: 'crate', crate: crateName },
    {
      reason: 'function',
      path: `${crateName}::size`,
      at: { file: `${crateName}/src/lib.rt`, line: 2, column: 1 },
      body: null,
      antt: { name: 'size' },
      const: false,
      header: 'fn size() -> u8',
      from_macro: false,
      exported: true,
      implementation: 'written',
      result: { written: 'u8', resolved: 'u8' },
      clauses: clausePlace === null
        ? []
        : [{ kind: 'ensures', name: null, text: '⊤', values: {}, starred: false, at: clausePlace }],
      clauses_complete: true,
    },
  ];
};

describe('readFunctionsOutcome', () =>
{
  it('answers a function of an internal crate for its package, with its places as they stand there', () =>
  {
    const reader = buildFunctionsReportReader(buildToolProject(specProjectWithInternalCrates));
    const codecPlace = { file: 'acme__top___codec/src/lib.rt', line: 1, column: 1 };
    const run = buildSpecToolRun({
      reader: reader,
      lines: [
        ...buildCrateLines('acme__base___table'),
        ...buildCrateLines('acme__top___codec', codecPlace),
        ...buildCrateLines('acme__top', codecPlace),
        { reason: 'contracts-finished', exit_status: 0, functions: 3, message: null },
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
