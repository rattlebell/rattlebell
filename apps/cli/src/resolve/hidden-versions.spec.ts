import { describe, expect, it } from 'vitest';

import { getSpecValue } from '../testing/bell-result.ts';
import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import {
  buildSpecDocumentLoader,
  buildSpecDocuments,
  listSpecVersions,
  specDocumentError,
} from '../testing/resolver-world.ts';
import { hideVersions } from './hidden-versions.ts';

const json = toSpecName('json');
const http = toSpecName('http');
const loadDocument = buildSpecDocumentLoader(buildSpecDocuments({
  json: listSpecVersions('1.0.0', '1.1.0', '1.2.0'),
  http: listSpecVersions('1.0.0', '1.1.0'),
}));

describe('hideVersions', () =>
{
  it('lists none of the hidden versions, and every one of another package', async () =>
  {
    const load = hideVersions(loadDocument, new Map([[json, new Set([toSpecVersion('1.1.0')])]]));

    expect(getSpecValue(await load(json)).versions.map(({ version }) => version)).toEqual(['1.0.0', '1.2.0']);
    expect(await load(http)).toEqual(await loadDocument(http));
  });

  it('answers one object for each name', async () =>
  {
    const load = hideVersions(loadDocument, new Map([[json, new Set([toSpecVersion('1.1.0')])]]));

    expect(getSpecValue(await load(json))).toBe(getSpecValue(await load(json)));
  });

  it('passes on a document that does not load', async () =>
  {
    const unknown = toSpecName('unknown');
    const load = hideVersions(loadDocument, new Map([[unknown, new Set([toSpecVersion('1.0.0')])]]));

    expect(await load(unknown)).toEqual({ success: false, error: specDocumentError });
  });
});
