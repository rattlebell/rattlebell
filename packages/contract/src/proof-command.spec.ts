import { describe, expect, it } from 'vitest';

import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { SPEC_BUILD_ARCHIVE, SPEC_COMPILER_INTEGRITY, SPEC_PROOF_KIT_ARCHIVE } from './listed-toolchains.fixtures.ts';
import {
  checkCommandJsonDocumentSchema,
  checkCommandResultSchema,
  getCheckExitStatus,
  getProveExitStatus,
  proveCommandJsonDocumentSchema,
  proveCommandResultSchema,
} from './proof-command.ts';

const compiler = buildSpecFoundationCompiler();
const provenance = {
  proofSystem: { name: 'cargo-rattle', methodVersion: 3 },
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
  proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
  bellVersion: '0.15.0',
};
const goal = {
  place: { path: 'crates/codec/src/lib.rt', line: 42, column: 7 },
  functionName: 'width',
  message: 'returns : ⟦0 < result⟧',
};
const detailed = {
  ...goal,
  brokenBy: { values: [{ name: 'n', value: '0' }], caveat: null },
  facts: [{ name: 'this-call', text: 'ThisCall' }],
  givens: [{ name: 'loop', type: 'I → Type' }],
  notes: ['no answer'],
  pastes: [{ purpose: 'answer', destination: { kind: 'folder', path: 'crates/codec/proofs' }, text: 'a proof\n' }],
};
const open = { state: 'refused', cause: { kind: 'goals-unproved', goalCount: 2, goals: [goal] } };
const accepted = { state: 'accepted', cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } } };
const rejected = { state: 'refused', cause: { kind: 'source-rejected', message: 'no main', place: null } };
const dependency = { state: 'refused', cause: { kind: 'dependency-refused', name: 'geometry', version: '1.0.0' } };
const skipped = { state: 'undecided', cause: { kind: 'not-reached' } };
const timeout = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 30 } };
const unsupported = { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['choice'] } };

const report = (answer: unknown, other: unknown = accepted) =>
{
  return {
    projectFolder: '/work/app',
    packages: [
      { name: 'geometry', version: '1.0.0', answer: other },
      { name: 'app', version: '1.1.0', answer: answer },
    ],
  };
};

describe('a proof on the command line', () =>
{
  it('reads the provenance, partial goal list and counts of a check', () =>
  {
    const result = {
      ...report(open, skipped),
      compiler: compiler,
      provenance: provenance,
      truncatedErrors: { found: 120, listed: 100 },
    };
    const document = { ok: true, result: result, asOf: '2026-01-03T02:00:00.000Z' };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
    expect(checkCommandResultSchema.safeParse(report(open)).success).toBe(false);
  });

  it('keeps every detail of a proof attempt and distinguishes absent hints from explicit empty ones', () =>
  {
    const second = { ...goal, brokenBy: null, facts: [], notes: [] };
    const answer = { ...open, cause: { ...open.cause, goals: [detailed, second] } };
    const document = { ok: true, result: { ...report(answer), truncatedErrors: { found: 120, listed: null } } };

    expect(proveCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads earlier results without a project folder and errors without a result', () =>
  {
    const { packages } = report(open);
    const result = { packages: packages, provenance: provenance, compiler: compiler };
    const error = { ok: false, error: { code: 'not-installed', message: 'Missing.', fix: 'Run bell install.' } };

    expect(checkCommandResultSchema.parse(result)).toEqual(result);
    expect(proveCommandResultSchema.parse({ packages: packages })).toEqual({ packages: packages });
    expect(checkCommandJsonDocumentSchema.parse(error)).toEqual(error);
    expect(proveCommandJsonDocumentSchema.parse(error)).toEqual(error);
  });

  it.each([
    { title: 'an empty project', fields: { packages: [] } },
    { title: 'no folder name', fields: { projectFolder: '' } },
    { title: 'negative error counts', fields: { truncatedErrors: { found: 1, listed: -1 } } },
    { title: 'a missing package answer', fields: report(null) },
    {
      title: 'a goal count below the list',
      fields: report({ ...open, cause: { ...open.cause, goals: [goal, goal, goal] } }),
    },
    {
      title: 'a position before the file',
      fields: report({
        ...rejected,
        cause: { ...rejected.cause, place: { ...goal.place, line: 0 } },
      }),
    },
  ])('refuses $title in both kinds of proof', ({ fields }) =>
  {
    const result = { ...report(open), ...fields };

    expect(proveCommandResultSchema.safeParse(result).success).toBe(false);
    expect(checkCommandResultSchema.safeParse({ ...result, compiler: compiler, provenance: provenance }).success)
      .toBe(false);
  });

  it.each([
    { brokenBy: { values: [], caveat: null } },
    { facts: [{ name: 'missing text' }] },
    { notes: [3] },
    { givens: [{ name: 'loop', type: false }] },
    { pastes: [{ purpose: 'answer', destination: { kind: 'file', path: '' }, text: 'a proof' }] },
  ])('checks the fields of a supplied hint %j', (hint) =>
  {
    const answer = { ...open, cause: { ...open.cause, goals: [{ ...goal, ...hint }] } };

    expect(proveCommandResultSchema.safeParse(report(answer)).success).toBe(false);
  });

  it.each([
    { title: 'every package accepted', result: report(accepted), check: 0, prove: 0 },
    { title: 'only open goals', result: report(open, skipped), check: 2, prove: 2 },
    { title: 'a dependency with an open goal', result: report(dependency, open), check: 2, prove: 2 },
    { title: 'a dependency with a rejected source', result: report(dependency, rejected), check: 2, prove: 1 },
    { title: 'mixed causes', result: report(open, unsupported), check: 2, prove: 1 },
    { title: 'the proof timed out', result: report(timeout, timeout), check: 3, prove: 1 },
    { title: 'an unsupported setting', result: report(unsupported), check: 3, prove: 1 },
  ])('distinguishes the two exit statuses for $title', ({ result, check, prove }) =>
  {
    expect(
      getCheckExitStatus(checkCommandResultSchema.parse({ ...result, compiler: compiler, provenance: provenance })),
    )
      .toBe(check);
    expect(getProveExitStatus(proveCommandResultSchema.parse(result))).toBe(prove);
  });
});
