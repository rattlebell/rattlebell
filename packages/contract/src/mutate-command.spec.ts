import { describe, expect, it } from 'vitest';

import type { MutantOutcome } from './mutate-command.ts';

import { formatMutantEdit, getMutateExitStatus, mutateCommandJsonDocumentSchema } from './mutate-command.ts';

const change = {
  functionPath: 'app::scale',
  place: { path: 'src/lib.rt', line: 4, column: 7 },
  kind: 'arithmetic',
  original: '*',
  replacement: '/',
};
const project = { projectFolder: '/project', name: 'app', version: '1.0.0', unmutatedFunctions: [] };
const run = { ...project, mutants: [], stoppedBy: null, failsOnSurvivors: false };
const settle = (...outcomes: (MutantOutcome | null)[]) => outcomes.map((outcome) => ({ ...change, outcome: outcome }));

describe('mutateCommandJsonDocumentSchema', () =>
{
  it.each([
    { fields: {}, status: 0 },
    { fields: { mutants: settle({ state: 'survived' }) }, status: 0 },
    { fields: { mutants: settle({ state: 'survived' }), failsOnSurvivors: true }, status: 2 },
    { fields: { mutants: settle({ state: 'undecided', message: 'timed out' }), failsOnSurvivors: true }, status: 3 },
    { fields: { mutants: settle(null), stoppedBy: 'timeout', failsOnSurvivors: true }, status: 3 },
    { fields: { mutants: settle(null), stoppedBy: 'max-mutants', failsOnSurvivors: true }, status: 0 },
    { fields: { mutants: settle({ state: 'survived' }, null), stoppedBy: 'interrupt' }, status: 130 },
    {
      fields: {
        kinds: ['arithmetic'],
        shard: { index: 1, count: 2, totalCount: 3 },
        sarifFile: '/report.sarif',
        mutants: settle(
          { state: 'caught', message: 'goal', place: null },
          { state: 'not-compiled', message: 'expected u8' },
        ),
        failsOnSurvivors: true,
      },
      status: 0,
    },
  ])('keeps a complete run and its exit status $status', ({ fields, status }) =>
  {
    const document = { ok: true, result: { ...run, ...fields } };
    const read = mutateCommandJsonDocumentSchema.parse(document);

    expect(read).toEqual(document);
    expect(read.ok && read.result.listed !== true && getMutateExitStatus(read.result)).toBe(status);
  });

  it('keeps a preview, whose changes have no outcome', () =>
  {
    const document = { ok: true, result: { ...project, listed: true, availableCount: 3, mutants: [change] } };

    expect(mutateCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it.each([
    { mutants: [change] },
    { mutants: settle(null) },
    { mutants: settle({ state: 'survived' }), stoppedBy: 'timeout' },
    { mutants: [{ ...change, kind: 'loop', outcome: null }], stoppedBy: 'timeout' },
    { mutants: [{ ...change, place: { ...change.place, line: 0 }, outcome: { state: 'survived' } }] },
    { failsOnSurvivors: undefined },
    { projectFolder: '' },
  ])('rejects a partial or inconsistent run %j', (fields) =>
  {
    expect(mutateCommandJsonDocumentSchema.safeParse({ ok: true, result: { ...run, ...fields } }).success).toBe(false);
  });
});

describe('formatMutantEdit', () =>
{
  it.each([
    { original: '*', replacement: '/', text: '`*` became `/`' },
    { original: 'count += 1;', replacement: '', text: '`count += 1;` was left out' },
    { original: `{\n  ${'x'.repeat(80)} }`, replacement: '0', text: `\`{ ${'x'.repeat(57)}…\` became \`0\`` },
  ])('writes $text', ({ original, replacement, text }) =>
  {
    expect(formatMutantEdit({ ...change, kind: 'result', original: original, replacement: replacement })).toBe(text);
  });
});
