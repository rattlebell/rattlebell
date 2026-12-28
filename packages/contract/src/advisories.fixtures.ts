import type { Advisory } from './advisories.ts';

import { advisorySchema } from './advisories.ts';

export const buildSpecAdvisory = (fields: object = {}): Advisory =>
{
  return advisorySchema.parse({
    id: 'RATTLEBELL-2026-0001',
    name: 'acme__file_path',
    summary: 'A crafted path escapes the folder it is joined to.',
    details: 'join takes a path with a leading slash as it is.\n\nCheck the path before the call, or take 1.4.2.',
    affected: [{ introduced: '1.0.0', fixed: '1.4.2' }, { introduced: '2.0.0', fixed: '2.1.0' }],
    severity: 'high',
    aliases: ['CVE-2026-12345'],
    references: [{ url: 'https://github.com/acme/file_path/pull/12' }],
    publishedAt: '2026-12-01T10:00:00.000Z',
    changedAt: '2026-12-02T10:00:00.000Z',
    withdrawnAt: null,
    ...fields,
  });
};
