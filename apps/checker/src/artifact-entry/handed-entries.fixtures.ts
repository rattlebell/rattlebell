import type { ArtifactEntry, ArtifactKind } from '@rattlebell/contract/artifact-entry';
import type { HandedEntry } from '@rattlebell/contract/check-assignment';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import { zstdCompressSync } from 'node:zlib';

import { computeSizedIntegrity } from '@rattlebell/archive/integrity';
import {
  ARTIFACT_ENTRY_FORMAT_VERSION,
  artifactEntryInputsSchema,
  artifactKinds,
  buildArtifactFileName,
  buildPackedArtifactFileName,
} from '@rattlebell/contract/artifact-entry';
import { specArtifactEntryInputs } from '@rattlebell/contract/artifact-entry.fixtures';
import { computeArtifactEntryKey } from '@rattlebell/proof-system/artifact-entry-key';

import { buildSpecArtifactText } from '../proof-folder.fixtures.ts';

// This file loads without vitest, since the image runs checks over such entries too.

const SPEC_FILES_HOST = 'files.example.com';
const SPEC_FILES_FOLDER = 'made-up-folder-5d2e';
const SPEC_FILE_SIGNATURE = 'made-up-file-signature';

// Every part of a signed address that says where its file lies or opens it. No log line and no answer may hold one.
export const specAddressParts = [SPEC_FILES_HOST, SPEC_FILES_FOLDER, SPEC_FILE_SIGNATURE];

export const buildSpecSignedUrl = (path: string): string =>
{
  return `https://${SPEC_FILES_HOST}/${SPEC_FILES_FOLDER}/${path}?signature=${SPEC_FILE_SIGNATURE}`;
};

// The bytes behind each signed address.
export type SpecSignedFiles = Map<string, Buffer>;

export type SpecFileRequest = {
  url: string;
  authorization: string | null;
  redirect: string | null;
};

// Stands before the files; null for an address the files answer.
export type AnswerSpecFile = (url: string, signal: AbortSignal | null) => Promise<Response> | null;

type SpecFileHost = {
  requests: SpecFileRequest[];
  fetch: typeof fetch;
};

// Answers the signed addresses, and hands every other one on.
export const createSpecFileHost = (params: {
  files: SpecSignedFiles;
  fetchOther: typeof fetch;
  answerFile?: AnswerSpecFile | undefined;
}): SpecFileHost =>
{
  const requests: SpecFileRequest[] = [];

  return {
    requests: requests,
    fetch: (input, init) =>
    {
      if (typeof input !== 'string' || !input.startsWith(`https://${SPEC_FILES_HOST}/`))
      {
        return params.fetchOther(input, init);
      }

      if (init?.signal?.aborted === true)
      {
        return Promise.reject(new DOMException(`The request of ${input} was aborted`, 'AbortError'));
      }

      requests.push({
        url: input,
        authorization: new Headers(init?.headers).get('authorization'),
        redirect: init?.redirect ?? null,
      });

      const answer = params.answerFile?.(input, init?.signal ?? null) ?? null;
      const bytes = params.files.get(input);

      if (answer !== null)
      {
        return answer;
      }

      return Promise.resolve(
        bytes === undefined ? new Response(null, { status: 404 }) : new Response(new Uint8Array(bytes)),
      );
    },
  };
};

// Of a host that never answers, such as one behind a broken connection.
export const waitForAbort = (url: string, signal: AbortSignal | null): Promise<Response> =>
{
  return new Promise((_resolve, reject) =>
  {
    signal?.addEventListener('abort', () =>
    {
      reject(new DOMException(`The request of ${url} was aborted`, 'AbortError'));
    });
  });
};

// Of version 1.0.0 of a package above no other, with the key its inputs have.
export const buildSpecPlan = (name: string, crates: Record<string, string[]>): ArtifactEntryPlan =>
{
  const inputs = artifactEntryInputsSchema.parse({
    ...specArtifactEntryInputs,
    name: name,
    version: '1.0.0',
    crates: Object.entries(crates).map(([crateName, dependencyNames]) =>
    {
      return { name: crateName, dependencyNames: dependencyNames };
    }),
    packagesBelow: {},
  });
  const key = computeArtifactEntryKey('proof', inputs);

  if (!key.success)
  {
    throw new Error(`The inputs of the spec have no key: ${key.error}.`);
  }

  return { inputs: inputs, key: key.value };
};

export type SpecHandedEntry = {
  handed: HandedEntry;
  // As it stands before changeDocument, so a spec that changes it finds the changed one in the files alone.
  document: ArtifactEntry;
  files: SpecSignedFiles;
};

export const getSpecArtifactUrl = (fileName: string): string =>
{
  return buildSpecSignedUrl(buildPackedArtifactFileName(fileName));
};

// The entry with other bytes behind the address of a file, of which its document says what it said before.
export const putSpecArtifact = (entry: SpecHandedEntry, fileName: string, packedBytes: Buffer): SpecHandedEntry =>
{
  return { ...entry, files: new Map(entry.files).set(getSpecArtifactUrl(fileName), packedBytes) };
};

// The entry a check of the package of the plan saved, as an assignment hands it over, with every kind of file.
export const buildSpecHandedEntry = (
  plan: ArtifactEntryPlan,
  changeDocument: (document: ArtifactEntry) => unknown = (document) => document,
): SpecHandedEntry =>
{
  const files: SpecSignedFiles = new Map();
  const artifactUrls: HandedEntry['artifactUrls'] = {};
  const artifacts = plan.inputs.crates.flatMap((crate) =>
  {
    return artifactKinds.map((kind: ArtifactKind) =>
    {
      const fileName = buildArtifactFileName(crate.name, kind);
      const plain = Buffer.from(buildSpecArtifactText(crate.name, kind));
      const packed = zstdCompressSync(plain);

      artifactUrls[fileName] = getSpecArtifactUrl(fileName);
      files.set(getSpecArtifactUrl(fileName), packed);

      return {
        crateName: crate.name,
        kind: kind,
        plain: computeSizedIntegrity(plain),
        packed: computeSizedIntegrity(packed),
      };
    });
  });
  const document: ArtifactEntry = {
    formatVersion: ARTIFACT_ENTRY_FORMAT_VERSION,
    kind: 'proof',
    key: plan.key,
    inputs: plan.inputs,
    artifacts: artifacts,
  };
  const documentBytes = Buffer.from(JSON.stringify(changeDocument(document)));
  const documentUrl = buildSpecSignedUrl(`${plan.inputs.name}/entry.json`);

  files.set(documentUrl, documentBytes);

  return {
    handed: {
      key: plan.key,
      document: { ...computeSizedIntegrity(documentBytes), url: documentUrl },
      artifactUrls: artifactUrls,
    },
    document: document,
    files: files,
  };
};
