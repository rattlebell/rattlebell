import { describe, expect, it } from 'vitest';

import { checkCommandJsonDocumentSchema } from './command-json.ts';

describe('checkCommandJsonDocumentSchema', () =>
{
  it('reads every state of a package without a target or a provenance, as an older bell writes them', () =>
  {
    const document = {
      ok: true,
      result: {
        packages: [
          { name: 'geometry', version: '1.0.0', state: 'accepted' },
          {
            name: 'app',
            version: '1.0.0',
            state: 'refused',
            refusal: { kind: 'dependency-refused', name: 'geometry', version: '1.0.0' },
          },
          { name: 'strings', version: '0.4.1', state: 'undecided', cause: { kind: 'timed-out' } },
        ],
      },
    };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads the target and the provenance of a result, also a target it does not know', () =>
  {
    const document = {
      ok: true,
      result: {
        packages: [
          {
            name: 'geometry',
            version: '1.0.0',
            state: 'refused',
            refusal: {
              kind: 'assumption-open',
              assumptions: [{ kind: 'extern-item', name: 'geometry::claimed_area' }],
            },
          },
        ],
        target: 'riscv64-linux',
        provenance: { checkRule: 2, toolchainIntegrity: null, proofKitIntegrity: null, bellVersion: '0.4.0' },
      },
    };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads every goal of a refused package, and a rejected source', () =>
  {
    const goals = [
      { goal: 'returns, line 5 : true', place: { path: 'src/lib.rt', line: 2, column: 1 } },
      { goal: 'overflow_add-result, line 9 : true', place: { path: 'src/lib.rt', line: 8, column: 1 } },
    ];
    const document = {
      ok: true,
      result: {
        packages: [
          {
            name: 'geometry',
            version: '1.0.0',
            state: 'refused',
            refusal: { kind: 'goal-failed', step: 'theorem', ...goals[0] },
            goals: goals,
          },
          {
            name: 'app',
            version: '1.0.0',
            state: 'refused',
            refusal: {
              kind: 'source-rejected',
              message: '`lbt` is not in scope',
              place: { path: 'specs/Lib.antt', line: 7, column: 20 },
            },
          },
        ],
      },
    };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads the error bell check ended with', () =>
  {
    const document = {
      ok: false,
      error: { code: 'bazel-not-found', message: 'bell check could not start `bazel`.', fix: 'Install Bazelisk.' },
    };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it.each([
    ['a state no check has', { ok: true, result: { packages: [{ name: 'app', version: '1.0.0', state: 'skipped' }] } }],
    ['a refused package without its refusal', {
      ok: true,
      result: { packages: [{ name: 'app', version: '1.0.0', state: 'refused' }] },
    }],
    ['a result without its packages', { ok: true, result: {} }],
    ['an error code bell does not know', { ok: false, error: { code: 'lost', message: 'm', fix: 'f' } }],
  ])('refuses %s', (_, document) =>
  {
    expect(checkCommandJsonDocumentSchema.safeParse(document).success).toBe(false);
  });
});
