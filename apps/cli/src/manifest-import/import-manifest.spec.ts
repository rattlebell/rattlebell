import { join } from 'node:path';

import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { specManifestFields } from '@rattlebell/contract/manifest.fixtures';
import { packageListingSchema } from '@rattlebell/contract/routes/packages';
import { afterEach, describe, expect, it } from 'vitest';

import type { SpecAgedVersion } from '../testing/package-documents.ts';
import type { ImportedManifest } from './import-draft.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { buildSpecAgedPackageDocument } from '../testing/package-documents.ts';
import { createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';
import { importManifest } from './import-manifest.ts';

const SEARCH_ROUTE = 'GET /api/v1/package-search';

const buildDocumentRoute = (name: string): string =>
{
  return `GET /api/v1/packages/${name}/document`;
};

const NOW = new Date('2026-01-01T00:00:00.000Z');

// Of the owner acme.
const publishSpecPackage = (name: string, versions: SpecAgedVersion[]): void =>
{
  const document = buildSpecAgedPackageDocument({ name: name, now: NOW, versions: versions });

  fakeRegistry.answerRoute(buildDocumentRoute(name), [buildJsonAnswer(200, document)]);
};

const answerAbsentPackage = (name: string): void =>
{
  const error = { code: 'not-found', message: `No package ${name}.`, fix: 'Check the name.' };

  fakeRegistry.answerRoute(buildDocumentRoute(name), [buildJsonAnswer(404, error)]);
};

const answerSearch = (names: string[]): void =>
{
  const packages = names.map((name) =>
  {
    return packageListingSchema.parse({
      name: name,
      owner: 'acme',
      description: 'Paths of files.',
      latestVersion: '1.1.0',
      latestVersionCheckState: 'accepted',
      updatedAt: '2026-01-01T00:00:00.000Z',
      weeklyDownloads: 0,
    });
  });

  fakeRegistry.answerRoute(SEARCH_ROUTE, [
    buildJsonAnswer(200, { packages: packages, similarPackages: [], nextCursor: null }),
  ]);
};

const importSpecFolder = async (cwd: string, from: string | null = null): Promise<ImportedManifest> =>
{
  const { context } = buildFakeRegistrySpecContext({ cwd: cwd, now: () => NOW });

  return getSpecValue(await importManifest({ context: context, from: from }));
};

const listRequestedPaths = (): string[] =>
{
  return fakeRegistry.requests.map((request) => request.path).toSorted();
};

afterEach(() =>
{
  fakeRegistry.reset();
});

describe('importManifest', () =>
{
  it('imports a package of cargo-rattle and takes only the dependencies it can prove', async () =>
  {
    const root = await createTemporaryFolderOfFiles({
      'app/Rattle.json': JSON.stringify({
        name: 'app',
        version: '0.3.0',
        crates: { app: { path: '.', deps: ['std', 'bits', 'text', 'paths', 'words'] } },
        packages: {
          bits: { version: '1.0.0', url: 'https://github.com/acme/bits/releases/bits.zip' },
          text: { version: '1.0.0', path: '../text' },
          words: { version: '1.0.0', url: 'https://github.com/other/words/releases/words.zip' },
        },
      }),
      'app/rattle.toml': '[package]\ndescription = "An app."\nlicense = "MIT"\n',
      'app/src/main.rt': '',
      'text/rattlebell.json': JSON.stringify({ ...specManifestFields, name: 'text' }),
    });

    publishSpecPackage('acme__bits', [{ version: '1.0.0' }, { version: '1.2.0' }, { version: '2.0.0' }]);
    publishSpecPackage('words', [{ version: '1.0.0' }]);
    answerAbsentPackage('bits');
    answerAbsentPackage('other__words');
    answerSearch(['acme__paths']);

    const { fields, report } = await importSpecFolder(join(root, 'app'));

    expect(fields).toEqual({
      name: 'app',
      version: '0.3.0',
      description: 'An app.',
      license: 'MIT',
      repository: null,
      readme: null,
      keywords: [],
      root: 'src/main.rt',
      dependencies: { acme__bits: '^1.0.0', text: { path: '../text', version: '^1.0.0' } },
    });
    expect(report).toMatchObject({
      tool: 'cargo-rattle',
      readFiles: ['Rattle.json', 'rattle.toml'],
      libraryCrates: ['std'],
      undecidedDependencies: [
        {
          crateName: 'paths',
          reason: 'no-owner-named',
          candidates: [{
            name: 'acme__paths',
            latestVersion: '1.1.0',
            addCall: `bell add --registry ${SPEC_REGISTRY_URL} @acme/paths`,
          }],
        },
        { crateName: 'words', reason: 'other-owner', candidates: [{ name: 'acme__paths' }] },
      ],
      decisions: [{
        key: 'dependencies',
        text: 'The crate "bits" is the package acme__bits, so the sources must name it acme__bits',
      }],
      withoutCounterpart: [],
      lookupError: null,
    });
  });

  it('names the call that imports each folder without a rattlebell.json', async () =>
  {
    const root = await createTemporaryFolderOfFiles({
      'app/Rattle.json': JSON.stringify({
        version: '0.3.0',
        crates: {
          app: { path: '.', deps: ['app_greet', 'http'] },
          app_greet: { path: 'crates/app_greet' },
        },
        packages: { http: { version: '1.0.0', path: '../http' } },
      }),
      'http/Rattle.json': '{"crates":{"http":{}}}',
    });
    const { report } = await importSpecFolder(join(root, 'app'));
    const texts = report.decisions.flatMap((decision) => decision.key === 'dependencies' ? [decision.text] : []);

    expect(texts).toEqual([
      'The folder "crates/app_greet" holds no rattlebell.json yet, so run `bell init --from ../../Rattle.json` in it',
      'The folder "../http" holds no rattlebell.json yet, so run `bell init --from` in it',
    ]);
  });

  it('imports a package of Rattlery whose BUILD.bazel names the crate', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({
      'rattlery.json': JSON.stringify({
        name: 'github.com/acme/plane-geometry',
        version: '1.4.0',
        description: 'Plane geometry.',
        license: 'Apache-2.0',
        deps: [{ name: 'github.com/acme/bits', version: '1.0.0' }],
      }),
      'BUILD.bazel': `load("@rattle//bazel:rules.bzl", "rattle_library")
rattle_library(name = "geometry", deps = ["@rtly_github.com_acme_bits//:bits"])
`,
      'src/lib.rt': '',
    });

    publishSpecPackage('bits', [{ version: '1.1.0' }]);
    answerAbsentPackage('acme__bits');

    const { fields, report } = await importSpecFolder(cwd);

    expect(fields).toMatchObject({
      name: 'geometry',
      version: '1.4.0',
      repository: 'https://github.com/acme/plane-geometry',
      root: 'src/lib.rt',
      dependencies: { bits: '^1.0.0' },
    });
    expect(report.readFiles).toEqual(['rattlery.json', 'BUILD.bazel']);
    expect(report.undecidedDependencies).toEqual([]);
  });

  it('takes the newest version an install takes now for a dependency without versions', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({
      'maraca.toml': `[package]
name = "app"
version = "0.1.0"

[dependencies]
bits = { git = "https://github.com/acme/bits" }
`,
    });

    publishSpecPackage('bits', [
      { version: '1.4.0' },
      { version: '1.5.0', platform: 'refused' },
      { version: '2.0.0', hoursAgo: 0 },
    ]);
    answerAbsentPackage('acme__bits');

    const { fields } = await importSpecFolder(cwd);

    expect(fields.dependencies).toEqual({ bits: '^1.4.0' });
  });

  it('names the file of the call in the error for a crate name another file states', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({
      'rattlery.json': '{"name":"github.com/acme/plane"}',
      'BUILD.bazel': `load("@rattle//bazel:rules.bzl", "rattle_library")
rattle_library(name = "Plane")
`,
    });
    const { context } = buildFakeRegistrySpecContext({ cwd: cwd });
    const error = getSpecError(await importManifest({ context: context, from: 'rattlery.json' }));

    expect(error.code).toBe('invalid-package-name');
    expect(error.message).toContain('cannot take a package from rattlery.json: its crate has the name "Plane"');
    expect(error.fix).toContain('where the project names it');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('imports without an answer of the registry and leaves each dependency undecided', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({
      'maraca.toml': `[package]
name = "app"
version = "0.1.0"

[dependencies]
bits = { git = "https://github.com/acme/bits", version = "1.0.0" }
`,
    });

    fakeRegistry.answerRoute(buildDocumentRoute('bits'), [UNREACHABLE_ANSWER]);
    fakeRegistry.answerRoute(buildDocumentRoute('acme__bits'), [UNREACHABLE_ANSWER]);

    const { fields, report } = await importSpecFolder(cwd, 'maraca.toml');

    expect(fields).toMatchObject({ name: 'app', version: '0.1.0', dependencies: {} });
    expect(report.undecidedDependencies).toMatchObject([
      { crateName: 'bits', reason: 'registry-not-reached', candidates: [] },
    ]);
    expect(report.lookupError?.code).toBe('registry-unreachable');
    expect(listRequestedPaths()).toEqual(['/api/v1/packages/acme__bits/document', '/api/v1/packages/bits/document']);
  });

  it('keeps an undecided dependency whose search fails', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({
      'Rattle.json': '{"version":"0.1.0","crates":{"app":{"deps":["paths"]}}}',
    });

    fakeRegistry.answerRoute(SEARCH_ROUTE, [UNREACHABLE_ANSWER]);

    const { report } = await importSpecFolder(cwd);

    expect(report.undecidedDependencies).toMatchObject([
      { crateName: 'paths', reason: 'no-owner-named', candidates: [] },
    ]);
    expect(report.lookupError?.code).toBe('registry-unreachable');
  });
});
