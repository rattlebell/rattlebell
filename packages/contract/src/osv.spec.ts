import { describe, expect, it } from 'vitest';

import { buildSpecAdvisory } from './advisories.fixtures.ts';
import { createJsonSchemaService } from './json-schema.fixtures.ts';
import publishedOsvSchema from './osv-schema.fixtures.json' with { type: 'json' };
import { osvDocumentSchema, toOsvDocument } from './osv.ts';

// The file validation/schema.json of https://github.com/ossf/osv-schema, version 1.9.3, at the commit
// 40c23c7f09b7e4cac8ab46f7e451e232e2bd7beb, under the Apache License 2.0.
const osvSchema = createJsonSchemaService(publishedOsvSchema);

describe('toOsvDocument', () =>
{
  it('writes every field of an advisory', () =>
  {
    expect(toOsvDocument(buildSpecAdvisory())).toEqual({
      schema_version: '1.9.3',
      id: 'x_RATTLEBELL-2026-0001',
      modified: '2026-12-02T10:00:00.000Z',
      published: '2026-12-01T10:00:00.000Z',
      aliases: ['CVE-2026-12345'],
      summary: 'A crafted path escapes the folder it is joined to.',
      details: 'join takes a path with a leading slash as it is.\n\nCheck the path before the call, or take 1.4.2.',
      affected: [{
        ranges: [{
          type: 'SEMVER',
          events: [{ introduced: '1.0.0' }, { fixed: '1.4.2' }, { introduced: '2.0.0' }, { fixed: '2.1.0' }],
        }],
        database_specific: { registry: 'https://rattlebell.com', package: 'acme__file_path' },
      }],
      references: [{ type: 'WEB', url: 'https://github.com/acme/file_path/pull/12' }],
      database_specific: { severity: 'high' },
    });
  });

  it('starts at 0 for a range from the first version on, and names no fix where there is none', () =>
  {
    const document = toOsvDocument(buildSpecAdvisory({ affected: [{ introduced: null, fixed: null }] }));

    expect(document.affected[0]?.ranges[0]?.events).toEqual([{ introduced: '0' }]);
  });

  it('leaves out the details an advisory does not have, and names the time of a withdrawal', () =>
  {
    const withdrawnAt = '2026-12-02T10:00:00.000Z';
    const document = toOsvDocument(buildSpecAdvisory({ details: null, withdrawnAt: withdrawnAt }));

    expect(document).not.toHaveProperty('details');
    expect(document.withdrawn).toBe(withdrawnAt);
    expect(toOsvDocument(buildSpecAdvisory())).not.toHaveProperty('withdrawn');
  });

  it.each([
    { kind: 'with every field', fields: {} },
    { kind: 'with the least it can hold', fields: { details: null, aliases: [], references: [] } },
    { kind: 'without a fix', fields: { affected: [{ introduced: null, fixed: null }] } },
    { kind: 'that was withdrawn', fields: { withdrawnAt: '2026-12-02T10:00:00.000Z' } },
  ])('passes the published schema of OSV and the one of the route for an advisory $kind', async (testCase) =>
  {
    const document = toOsvDocument(buildSpecAdvisory(testCase.fields));

    expect(await osvSchema.findMarks(document)).toEqual([]);
    expect(osvDocumentSchema.parse(document)).toEqual(document);
  });

  // A schema the language service cannot read would take every document.
  it.each([
    { fault: 'an id without a known prefix', fields: { id: 'RATTLEBELL-2026-0001' } },
    { fault: 'an ecosystem outside the list', fields: { affected: [{ package: { ecosystem: 'Rattle', name: 'a' } }] } },
    { fault: 'a time without seconds', fields: { modified: '2026-12-02T10:00Z' } },
    { fault: 'a field OSV does not know', fields: { package: 'acme__file_path' } },
  ])('is held to a schema that refuses $fault', async (testCase) =>
  {
    const document = { ...toOsvDocument(buildSpecAdvisory()), ...testCase.fields };

    expect(await osvSchema.findMarks(document)).toHaveLength(1);
  });
});
