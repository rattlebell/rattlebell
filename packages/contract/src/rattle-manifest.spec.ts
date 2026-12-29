import { describe, expect, it } from 'vitest';

import { rattleManifestSchema } from './rattle-manifest.ts';

const MANIFEST = {
  name: 'acme__demo',
  version: '1.0.0',
  crates: {
    acme__demo: { path: '.', deps: ['core', 'std', 'file_path', 'acme__demo___codec'] },
    acme__demo___codec: { path: 'crates/codec', deps: ['std'] },
    file_path: { path: 'vendor/file_path', deps: [] },
  },
};

describe('rattleManifestSchema', () =>
{
  it('keeps the crates of a project with what each one links: packages, internal crates, and the library', () =>
  {
    expect(rattleManifestSchema.parse(MANIFEST)).toEqual(MANIFEST);
  });

  it('keeps the packages a project is compiled with, each with its version and its folder', () =>
  {
    const manifest = {
      ...MANIFEST,
      packages: { acme__http: { version: '1.2.0-beta.1', path: 'dependencies/acme__http' } },
    };

    expect(rattleManifestSchema.parse(manifest)).toEqual(manifest);
  });

  it.each([
    {
      case: 'a package without a version',
      manifest: { ...MANIFEST, packages: { acme__http: { path: 'dependencies/acme__http' } } },
    },
    { case: 'a field rattlebell does not generate', manifest: { ...MANIFEST, requires: {} } },
    { case: 'the name of an internal crate for the project', manifest: { ...MANIFEST, name: 'acme__demo___codec' } },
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
