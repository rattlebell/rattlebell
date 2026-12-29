import type { SpecRequest } from '@rattlebell/child-process/spec-registry.fixtures';
import type { RequestListener } from 'node:http';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { SpecCheckEnd, SpecCheckParams } from './run-platform-check.fixtures.ts';

import { answerBytes, answerJson, startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildTarballKey } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';

import {
  buildCheckedPackage,
  buildParserPackages,
  buildSpecPackageDocument,
  checkerEnvironmentVariables,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';
import { createPrivateCheckLog, formatCheckerLogLine } from './checker/log.ts';
import {
  buildRegistryObjects,
  compilerKey,
  loadBucketObject,
  runningCheck,
  runSpecCheckAgainst,
  STARTED_AT_MS,
} from './run-platform-check.fixtures.ts';
import { listedToolchain } from './spec-toolchain.fixtures.ts';

export const SPEC_READ_TOKEN = 'made-up-read-token';
export const SPEC_SIGNATURE = 'made-up-signature';
// Stands in the root file of the private package under check.
export const SPEC_SOURCE_LINE = 'fn made_up_recipe() {}';

export const grammarName = packageNameSchema.parse('acme__grammar');
export const grammarVersion = versionSchema.parse('0.3.0');

export const memberCheckPath = `/api/v1/members/packages/${parserName}/versions/${parserVersion}/checks/${
  encodeURIComponent(compilerKey)
}`;
export const parserDownloadPath = `/${parserName}.tgz?signature=${SPEC_SIGNATURE}`;

type PrivateSpecRun = SpecCheckEnd & {
  // What the check wrote to stdout, line by line.
  logText: string;
  registryRequests: SpecRequest[];
  storageRequests: SpecRequest[];
  // The keys the check asked the bucket of the registry for.
  bucketKeys: string[];
  // The keys of the private tarballs there, which the bucket could serve.
  privateTarballKeys: string[];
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

export const answerSignedUrl = (url: string, checkedPackage: Pick<CheckedPackage, 'integrity'>): RequestListener =>
{
  return answerJson(
    200,
    JSON.stringify({ url: url, expiresAt: '2026-12-21T09:05:00.000Z', integrity: checkedPackage.integrity }),
  );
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
  const grammarDownloadPath = `/${grammarName}.tgz?signature=${SPEC_SIGNATURE}`;
  const storage = await startSpecRegistry({
    [parserDownloadPath]: answerBytes(parser.tarball),
    [grammarDownloadPath]: answerBytes(grammar.tarball),
    ...params.storageAnswers,
  });
  const checkRun = { ...runningCheck, dependencies: { [grammarName]: grammarVersion, [textName]: textVersion } };
  const registry = await startSpecRegistry({
    '/api/v1/toolchain-list': answerJson(200, JSON.stringify({ toolchains: [listedToolchain] })),
    [memberCheckPath]: answerJson(200, JSON.stringify(checkRun)),
    [`/api/v1/members/packages/${parserName}/document`]: answerDocument(parser),
    [`/api/v1/members/packages/${parserName}/versions/${parserVersion}/tarball`]: answerSignedUrl(
      `${storage.url}${parserDownloadPath}`,
      parser,
    ),
    [`/api/v1/members/packages/${grammarName}/document`]: answerDocument(grammar),
    [`/api/v1/members/packages/${grammarName}/versions/${grammarVersion}/tarball`]: answerSignedUrl(
      `${storage.url}${grammarDownloadPath}`,
      grammar,
    ),
    [`/api/v1/packages/${textName}/document`]: answerDocument(text),
    ...params.registryAnswers,
  });
  // The bucket holds the private tarballs too, so a run that asks it for one shows in the keys alone.
  const registryObjects = buildRegistryObjects([parser, grammar, text]);
  const bucketKeys: string[] = [];
  const logLines: string[] = [];
  const checkEnd = await runSpecCheckAgainst({
    ...params,
    registryUrl: registry.url,
    fetch: fetch,
    readToken: SPEC_READ_TOKEN,
    loadRegistryObject: (key) =>
    {
      bucketKeys.push(key);

      return Promise.resolve(loadBucketObject(registryObjects, key));
    },
    log: createPrivateCheckLog((event, facts) =>
    {
      logLines.push(formatCheckerLogLine({
        timeMs: STARTED_AT_MS,
        runId: checkerEnvironmentVariables['PLATFORM_CHECK_RUN_ID'] ?? null,
        event: event,
        facts: facts,
      }));
    }),
  });

  return {
    ...checkEnd,
    logText: logLines.join(''),
    registryRequests: registry.requests,
    storageRequests: storage.requests,
    bucketKeys: bucketKeys,
    privateTarballKeys: [parser, grammar].map((entry) => buildTarballKey(entry.name, entry.version)),
  };
};
