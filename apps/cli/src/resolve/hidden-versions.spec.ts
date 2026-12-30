import { describe, expect, it } from 'vitest';

import type { IsVersionHidden } from './hidden-versions.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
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

const isJsonHidden: IsVersionHidden = (name, version) =>
{
  return name === json && version === '1.1.0';
};

describe('hideVersions', () =>
{
  it('lists none of the hidden versions, and every one of another package', async () =>
  {
    const load = hideVersions(loadDocument, isJsonHidden);

    expect(getSpecValue(await load(json)).versions.map(({ version }) => version)).toEqual(['1.0.0', '1.2.0']);
    expect(await load(http)).toEqual(await loadDocument(http));
  });

  it('answers one object for each name', async () =>
  {
    const load = hideVersions(loadDocument, isJsonHidden);

    expect(getSpecValue(await load(json))).toBe(getSpecValue(await load(json)));
  });

  it('passes on a document that does not load', async () =>
  {
    const load = hideVersions(loadDocument, () => true);

    expect(await load(toSpecName('unknown'))).toEqual({ success: false, error: specDocumentError });
  });
});
