import { describe, expect, it } from 'vitest';

import { checkCommandJsonDocumentSchema } from './command-json.ts';

describe('checkCommandJsonDocumentSchema', () =>
{
  it('reads every state of a package, and keeps the cause of an undecided one as it came', () =>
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
