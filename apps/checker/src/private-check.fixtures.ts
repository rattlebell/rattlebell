import type { SpecRequest } from '@rattlebell/child-process/spec-registry.fixtures';
import type { PackageName } from '@rattlebell/contract/names';
import type { RequestListener } from 'node:http';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { SpecCheckEnd, SpecCheckParams } from './run-platform-check.fixtures.ts';

import assert from 'node:assert/strict';

import { answerBytes, answerJson, startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';

import {
  buildGrammarPackages,
  buildSpecPackageDocument,
  grammarName,
  parserName,
  parserVersion,
  textName,
} from './checked-packages.fixtures.ts';
import { compilerKey, listVersionsBelow, runningCheck, runSpecCheckAgainst } from './run-platform-check.fixtures.ts';
import { listedToolchain } from './spec-toolchain.fixtures.ts';

export const SPEC_READ_TOKEN = 'made-up-read-token';
export const SPEC_SIGNATURE = 'made-up-signature';
// Stands in the root file of the private package under check.
export const SPEC_SOURCE_LINE = 'fn made_up_recipe() {}';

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
  // acme__parser and acme__grammar are private, and core_text is public.
  const { parser, grammar, text } = buildGrammarPackages({ 'src/lib.rt': `${SPEC_SOURCE_LINE}\n` });
  // The bucket holds the private tarballs too, so a run that asks it for one shows in the keys alone.
  const packages = [parser, grammar, text];
  const downloads = [parser, grammar].map((entry) =>
    [buildDownloadPath(entry.name), answerBytes(entry.tarball)] as const
  );
  const storage = await startSpecRegistry({ ...Object.fromEntries(downloads), ...params.storageAnswers });
  const checkRun = { ...runningCheck, dependencies: listVersionsBelow(packages) };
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
    packages: packages,
  });
  const logText = JSON.stringify(checkEnd.logEntries);

  // A crate carries the name of its package, and so does each path of a crate.
  assert.deepEqual([parserName, grammarName, textName].filter((name) => logText.includes(name)), []);

  return { ...checkEnd, registryRequests: registry.requests, storageRequests: storage.requests };
};
