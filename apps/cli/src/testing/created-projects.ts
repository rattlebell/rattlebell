import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { BellError } from '@rattlebell/contract/errors';
import type { ImportedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { RecordingSpecContext } from './command-context.ts';

import { compilerPinSchema } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecImportedToolchain } from '@rattlebell/contract/listed-toolchains.fixtures';

import { createPackageStore } from '../lib/store.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

export const SPEC_NEWEST_PIN = compilerPinSchema.parse('rattle-foundation@0.1.0-preview.3');

export const specWriteError: BellError = {
  code: 'file-system-failed',
  message: 'rattlebell could not write the file: the file system answered ENOSPC.',
  fix: 'Free some space, then run the same bell command again.',
};

const buildListedToolchain = (version: string): ImportedToolchain =>
{
  return buildSpecImportedToolchain({
    compiler: buildSpecFoundationCompiler(version),
    importedAt: '2026-12-21T10:00:00.000Z',
    proofKit: null,
  });
};

// The list of a registry whose newest release SPEC_NEWEST_PIN names.
export const answerSpecToolchains = (): Promise<Response> =>
{
  return Promise.resolve(Response.json({
    toolchains: [buildListedToolchain('0.1.0-preview.3'), buildListedToolchain('0.1.0-preview.2')],
  }));
};

// A context for a command that makes a project, with a store of its own; answerRequest answers every request.
export const buildCreatingSpecContext = async (params: {
  cwd: string;
  answerRequest: () => Promise<Response>;
  env?: Record<string, string>;
  storePath?: string;
}): Promise<RecordingSpecContext> =>
{
  const requestedUrls: string[] = [];
  const reportedEvents: RecordingSpecContext['reportedEvents'] = [];
  const context = buildSpecCommandContextFromFetch({
    cwd: params.cwd,
    env: params.env ?? {},
    fetch: (input) =>
    {
      requestedUrls.push(input instanceof Request ? input.url : String(input));

      return params.answerRequest();
    },
    store: createPackageStore(params.storePath ?? join(await createTemporaryFolder(), 'store')),
    report: (event) =>
    {
      reportedEvents.push(event);
    },
  });

  return { context: context, requestedUrls: requestedUrls, reportedEvents: reportedEvents };
};

// Each file and link below the folder but those bell keeps for itself, relative to it and in order.
export const listSpecProjectFiles = async (folderPath: string): Promise<string[]> =>
{
  const entries = await readdir(folderPath, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(folderPath.length + 1))
    .filter((path) => !path.startsWith('.rattlebell/'))
    .toSorted();
};
