import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { PackageStore } from './store.ts';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { saveSpecStoredManifest, toSpecStoredVersion } from '../testing/stored-packages.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createPackageStore } from './store.ts';
import { loadStoredPackage } from './stored-package.ts';

const httpManifest = buildSpecCrateManifest({ name: 'acme__http', dependencies: { json: '^1.0.0' } });
const httpVersion = toSpecStoredVersion(httpManifest);

let store: PackageStore;

beforeEach(async () =>
{
  store = createPackageStore(await createTemporaryFolder());
});

describe('loadStoredPackage', () =>
{
  it('loads the manifest of a version with the folder it stands in', async () =>
  {
    const folderPath = await saveSpecStoredManifest(store, httpManifest);

    expect(await loadStoredPackage(store, httpVersion)).toMatchObject({
      kind: 'loaded',
      proofPackage: {
        manifest: { name: 'acme__http', version: '1.0.0', dependencies: { json: '^1.0.0' } },
        folderPath: folderPath,
      },
    });
  });

  it('answers unreadable for a version the store does not hold, and for a damaged manifest', async () =>
  {
    expect(await loadStoredPackage(store, httpVersion)).toMatchObject({
      kind: 'unreadable',
      error: { code: 'manifest-not-found' },
    });

    const folderPath = await saveSpecStoredManifest(store, httpManifest);
    await writeFile(join(folderPath, MANIFEST_FILE_NAME), '{');

    expect(await loadStoredPackage(store, httpVersion)).toMatchObject({
      kind: 'unreadable',
      error: { code: 'invalid-manifest' },
    });
  });

  it.each([
    { manifest: buildSpecCrateManifest({ name: 'json' }), foundText: 'json 1.0.0' },
    { manifest: buildSpecCrateManifest({ name: 'acme__http', version: '2.0.0' }), foundText: '@acme/http 2.0.0' },
  ])('names $foundText in place of the version asked for', async (testCase) =>
  {
    await saveSpecStoredManifest(store, testCase.manifest, httpVersion);

    expect(await loadStoredPackage(store, httpVersion)).toEqual({
      kind: 'mismatched',
      fault: `rattlebell.json of @acme/http 1.0.0 names ${testCase.foundText}`,
    });
  });
});
