// A version of a package document before its parse, so a spec can also give it what the schema refuses.
export const buildSpecVersionEntry = (version: string, fields: object = {}): object =>
{
  return {
    version: version,
    state: 'published',
    integrity: `sha256-${'A'.repeat(43)}=`,
    sizeBytes: 100,
    publishedAt: '2026-01-01T00:00:00.000Z',
    dependencies: {},
    description: 'An HTTP parser.',
    license: 'Apache-2.0 OR MIT',
    targets: [],
    proof: null,
    repository: null,
    keywords: [],
    yank: null,
    deprecation: null,
    advisories: [],
    publisher: null,
    trustedPublisher: null,
    checks: [],
    ...fields,
  };
};
