import { z } from 'zod';

import type { BellResult } from '@rattlebell/contract/errors';

import { dependencyCombinationSchema } from '@rattlebell/contract/checks';
import { collectResults, formatInvalidFields } from '@rattlebell/contract/errors';
import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { findRegistryOrigin } from '@rattlebell/contract/registry-origin';
import { hasUniqueTexts } from '@rattlebell/contract/unique-texts';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import type { KeptPackageRecord } from './kept-programs.ts';

import { loadJsonFile, sortKeysByCodeUnit } from './json-file.ts';
import { requestedProgramsSchema } from './kept-programs.ts';

const haveDistinctNames = (entries: { name: string; }[]): boolean =>
{
  return hasUniqueTexts(entries.map((entry) => entry.name));
};

const exportedPackageSchema = z.strictObject({
  registryUrl: z.string().refine((url) => findRegistryOrigin(url) === url, 'expected a registry origin'),
  name: packageNameSchema,
  version: versionSchema,
  requestedPrograms: z.discriminatedUnion('kind', [
    z.strictObject(requestedProgramsSchema.options[0].shape),
    z.strictObject(requestedProgramsSchema.options[1].shape),
  ]),
  dependencies: dependencyCombinationSchema,
  programs: z.array(z.strictObject({
    name: programNameSchema,
    origin: z.enum(['proved', 'built']),
    integrity: integritySchema,
  })).min(1).refine(haveDistinctNames, 'a command name is repeated'),
}).refine(({ requestedPrograms, programs }) =>
{
  // A named program can have gone away since the request, while the others are still kept.
  return requestedPrograms.kind === 'every'
    || (hasUniqueTexts(requestedPrograms.names)
      && programs.every((program) => requestedPrograms.names.includes(program.name)));
}, 'expected distinct requests covering every command');

const programExportSchema = z.strictObject({
  formatVersion: z.literal(1),
  packages: z.array(exportedPackageSchema).refine(haveDistinctNames, 'a package name is repeated'),
});

export type ExportedPackage = z.infer<typeof exportedPackageSchema>;
export type ProgramExport = z.infer<typeof programExportSchema>;

export const exportKeptPackages = (records: KeptPackageRecord[]): BellResult<ProgramExport> =>
{
  const kept = collectResults(records.map((record) => record.keptPackage));

  if (!kept.success)
  {
    return kept;
  }

  // Spell out what travels. In particular a command path belongs to this machine alone.
  const packages = kept.value.map((entry) =>
  {
    return {
      name: entry.name,
      version: entry.version,
      registryUrl: entry.registryUrl,
      requestedPrograms: entry.requestedPrograms,
      dependencies: sortKeysByCodeUnit(entry.dependencies),
      programs: entry.commands.map(({ name, origin, integrity }) => ({
        name: name,
        origin: origin,
        integrity: integrity,
      })),
    };
  });
  const parsed = programExportSchema.safeParse({ formatVersion: 1, packages: packages });

  return parsed.success ? { success: true, value: parsed.data } : {
    success: false,
    error: {
      code: 'file-system-failed',
      message: `Cannot export the kept programs (${formatInvalidFields(parsed.error.issues)}).`,
      fix: 'Check the registries and command names of the records under kept-programs in RATTLEBELL_HOME.',
    },
  };
};

// Accept the output of --json too. An error or an ordinary listing has neither shape.
const replySchema = z.strictObject({ ok: z.literal(true), result: z.unknown() });
const inputSchema = z.preprocess((value) =>
{
  const reply = replySchema.safeParse(value);

  return reply.success ? reply.data.result : value;
}, programExportSchema);

export const loadProgramExport = async (filePath: string): Promise<BellResult<ProgramExport>> =>
{
  const read = await loadJsonFile({ filePath: filePath, schema: inputSchema, kind: 'project' });

  if (read.kind === 'parsed')
  {
    return { success: true, value: read.value };
  }

  const reason = read.kind === 'unreadable'
    ? read.systemCode
    : read.kind === 'absent'
    ? 'no such file'
    : read.kind === 'invalid'
    ? read.issueList
    : 'expected JSON';

  return {
    success: false,
    error: {
      code: 'invalid-request',
      message: `Could not read the exported programs in ${filePath} (${reason}).`,
      fix: 'Give --from a file written by `bell ls -g --export`.',
    },
  };
};
