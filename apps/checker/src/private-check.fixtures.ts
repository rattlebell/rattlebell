import type { SpecRequest } from '@rattlebell/child-process/spec-registry.fixtures';
import type { PackageName } from '@rattlebell/contract/names';
import type { RequestListener } from 'node:http';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { SpecCheckEnd, SpecCheckParams } from './run-platform-check.fixtures.ts';

import assert from 'node:assert/strict';

import { answerBytes, answerJson, startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import {
  buildCheckedPackage,
  buildParserPackages,
  buildSpecPackageDocument,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';
import { compilerKey, runningCheck, runSpecCheckAgainst } from './run-platform-check.fixtures.ts';
import { listedToolchain } from './spec-toolchain.fixtures.ts';

export const SPEC_READ_TOKEN = 'made-up-read-token';
export const SPEC_SIGNATURE = 'made-up-signature';
// Stands in the root file of the private package under check.
export const SPEC_SOURCE_LINE = 'fn made_up_recipe() {}';

const grammarName = packageNameSchema.parse('acme__grammar');
const grammarVersion = versionSchema.parse('0.3.0');

// The path of a signed URL of the storage, with its signature.
const buildDownloadPath = (name: PackageName): string =>
{
  return `/${name}.tgz?signature=${SPEC_SIGNATURE}`;
};

export const memberCheckPath = `/api/v1/members/packages/${parserName}/versions/${parserVersion}/checks/${
  encodeURIComponent(compilerKey)
}`;
export const parserDownloadPath = buildDownloadPath(parserName);

type PrivateSpecRun = SpecCheckEnd & {
  registryRequests: SpecRequest[];
  storageRequests: SpecRequest[];
};

// acme__parser 1.4.0, which is private, depends on acme__grammar, which is private too, and on the public core_text.
const buildPrivatePackages = (): { parser: CheckedPackage; grammar: CheckedPackage; text: CheckedPackage; } =>
{
  return {
    parser: buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: { [grammarName]: '^0.3.0', [textName]: '^2.0.0' },
      extraFiles: { 'src/lib.rt': `${SPEC_SOURCE_LINE}\n` },
    }),
    grammar: buildCheckedPackage({ name: grammarName, version: grammarVersion, dependencies: {} }),
    text: buildParserPackages().text,
  };
};

const answerDocument = (checkedPackage: CheckedPackage): RequestListener =>
{
  const document = buildSpecPackageDocument({ ...checkedPackage, sizeBytes: checkedPackage.tarball.length });

  return answerJson(200, JSON.stringify(document));
};

// The answers of the two member routes of a private package, each by its path.
const answerMemberPackage = (storageUrl: string, checkedPackage: CheckedPackage): Record<string, RequestListener> =>
{
  const packagePath = `/api/v1/members/packages/${checkedPackage.name}`;
  const signedUrl = {
    url: `${storageUrl}${buildDownloadPath(checkedPackage.name)}`,
    expiresAt: '2026-12-21T09:05:00.000Z',
    integrity: checkedPackage.integrity,
  };

  return {
    [`${packagePath}/document`]: answerDocument(checkedPackage),
    [`${packagePath}/versions/${checkedPackage.version}/tarball`]: answerJson(200, JSON.stringify(signedUrl)),
  };
};

// Runs the check of a private package with a read token, against a registry over HTTP whose storage stands on another
// origin.
export const runPrivateSpecCheck = async (
  params: SpecCheckParams & {
    // Each stands in the place of the answer of its path.
    registryAnswers?: Record<string, RequestListener>;
    storageAnswers?: Record<string, RequestListener>;
  },
): Promise<PrivateSpecRun> =>
{
  const { parser, grammar, text } = buildPrivatePackages();
  const downloads = [parser, grammar].map((entry) =>
    [buildDownloadPath(entry.name), answerBytes(entry.tarball)] as const
  );
  const storage = await startSpecRegistry({ ...Object.fromEntries(downloads), ...params.storageAnswers });
  const checkRun = { ...runningCheck, dependencies: { [grammarName]: grammarVersion, [textName]: textVersion } };
  const registry = await startSpecRegistry({
    '/api/v1/toolchain-list': answerJson(200, JSON.stringify({ toolchains: [listedToolchain] })),
    [memberCheckPath]: answerJson(200, JSON.stringify(checkRun)),
    ...answerMemberPackage(storage.url, parser),
    ...answerMemberPackage(storage.url, grammar),
    [`/api/v1/packages/${textName}/document`]: answerDocument(text),
    ...params.registryAnswers,
  });
  const checkEnd = await runSpecCheckAgainst({
    ...params,
    registryUrl: registry.url,
    fetch: fetch,
    secretTexts: [SPEC_READ_TOKEN, SPEC_SIGNATURE, storage.url],
    readToken: SPEC_READ_TOKEN,
    // The bucket holds the private tarballs too, so a run that asks it for one shows in the keys alone.
    packages: [parser, grammar, text],
  });
  const logText = JSON.stringify(checkEnd.logEntries);

  // A crate carries the name of its package, and so does each path of a crate.
  assert.deepEqual([parserName, grammarName, textName].filter((name) => logText.includes(name)), []);

  return { ...checkEnd, registryRequests: registry.requests, storageRequests: storage.requests };
};
