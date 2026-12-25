import { describe, expect, it } from 'vitest';

import { rattleManifestSchema } from './rattle-manifest.ts';

const MANIFEST = {
  name: 'acme__demo',
  version: '1.0.0',
  crates: {
    acme__demo: { path: '.', deps: ['core', 'std', 'file_path'] },
    file_path: { path: 'vendor/file_path', deps: [] },
  },
};

describe('rattleManifestSchema', () =>
{
  it('keeps the crates of a project with what each one links, its own crates and those of the library', () =>
  {
    expect(rattleManifestSchema.parse(MANIFEST)).toEqual(MANIFEST);
  });

  it.each([
    { case: 'a field rattlebell does not generate', manifest: { ...MANIFEST, requires: {} } },
    { case: 'a crate without a folder', manifest: { ...MANIFEST, crates: { acme__demo: { path: '', deps: [] } } } },
    {
      case: 'a crate that links no name',
      manifest: { ...MANIFEST, crates: { acme__demo: { path: '.', deps: ['-l'] } } },
    },
  ])('refuses $case', (testCase) =>
  {
    expect(rattleManifestSchema.safeParse(testCase.manifest).success).toBe(false);
  });
});
