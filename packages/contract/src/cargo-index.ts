import { z } from 'zod';

import type { ProofSystemIdentity } from './checks.ts';
import type { CompilerIdentity } from './compilers.ts';
import type { CrateName, PackageName } from './names.ts';
import type { PackageDocument, PackageVersion } from './package-document.ts';
import type { Version } from './versions.ts';

import { compareCodeUnits } from './code-unit-order.ts';
import { getFileName } from './file-name.ts';
import { CRATE_NAME_MAX_LENGTH } from './limits.ts';
import { listedArchiveSchema } from './listed-toolchains.ts';
import {
  internalCrateNameSchema,
  isWindowsDeviceName,
  listSortedPackageEntries,
  packageNameSchema,
  splitInternalCrateName,
} from './names.ts';
import { findCountingCheck } from './package-document.ts';
import { buildArchivePath } from './registry-layout.ts';
import { hasUniqueTexts } from './unique-texts.ts';
import { compareVersions, integrityToHexDigest, versionSchema } from './versions.ts';

// The package index that cargo-rattle of the Rattle Foundation reads, by rfcs/0000-package-index.md of its repository at
// v0.1.0-preview.3. Where the reader in stack/cargo-rattle differs from that text, this module follows the reader.

// The Foundation reserves these names in its index.
const refusedNameExpression = /^(?:rattle|cargo|antt)$/u;

const indexedNameSchema = packageNameSchema.refine(
  (name) =>
  {
    return name.length >= 3
      && name.length <= CRATE_NAME_MAX_LENGTH
      && !refusedNameExpression.test(name)
      && !isWindowsDeviceName(name);
  },
  'not a package name the index of cargo-rattle takes',
);

const indexedInternalCrateNameSchema = internalCrateNameSchema.refine(
  (name) => name.length <= CRATE_NAME_MAX_LENGTH,
  'not a name of an internal crate the index of cargo-rattle takes',
);

const indexedVersionSchema = versionSchema.refine(
  (version) => /^\d{1,9}\.\d{1,9}\.\d{1,9}$/u.test(version),
  'not a version of three numbers of at most nine digits',
);

// cargo-rattle downloads an archive from https on a lower-case domain with a dot alone, and from no other port.
export const cargoIndexOriginSchema = z.string()
  .regex(/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/u)
  .brand<'CargoIndexOrigin'>();

export type CargoIndexOrigin = z.infer<typeof cargoIndexOriginSchema>;

const CARGO_ARCHIVE_MAX_BYTES = 32 * 1024 * 1024;

// The ZIP that cargo-rattle downloads of a version, not the tarball bell installs.
export const cargoArchiveSchema = listedArchiveSchema.extend({
  sizeBytes: listedArchiveSchema.shape.sizeBytes.max(CARGO_ARCHIVE_MAX_BYTES),
  // The requires of the Rattle.json in the ZIP, since cargo-rattle refuses a record that says anything else.
  requires: z.record(indexedNameSchema, indexedVersionSchema),
  // The crates of the ZIP beside the one of the package; empty for a ZIP stored without the field.
  internalCrateNames: z.array(indexedInternalCrateNameSchema)
    .refine(hasUniqueTexts, 'names a crate twice')
    .default([]),
});

export type CargoArchive = z.infer<typeof cargoArchiveSchema>;

const INDEX_BASE_PATH = '/index';

export const cargoIndexConfig = { path: `${INDEX_BASE_PATH}/config.json`, text: '{"schema":1}\n' };

export const buildCargoIndexPath = (name: PackageName): string =>
{
  return `${INDEX_BASE_PATH}/packages/${name.slice(0, 2)}/${name}.json`;
};

// The inverse of buildCargoIndexPath on a decoded path; null for every path it does not build.
export const parseCargoIndexPath = (path: string): PackageName | null =>
{
  const fileName = getFileName(path);
  const name = packageNameSchema.safeParse(fileName.replace(/\.json$/u, ''));

  // Only a path the name gives back is its path, so none in the folder of other letters passes.
  return name.success && buildCargoIndexPath(name.data) === path ? name.data : null;
};

// What the format takes as the reason of a yank.
const yankReasonExpression = /^(?! )(?:[^\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u{2800}]| ){1,280}(?<! )$/u;

const formatYankReason = (message: string): string =>
{
  return yankReasonExpression.test(message) ? message : 'Yanked by the publisher';
};

type CargoIndexRecordVersion = {
  t: 'version';
  vers: Version;
  url: string;
  sha256: string;
  size: CargoArchive['sizeBytes'];
  crates: CrateName[];
  requires: CargoArchive['requires'];
  license: PackageVersion['license'];
  rattlebell_check: {
    state: 'accepted';
    compiler: Pick<CompilerIdentity, 'distribution' | 'version' | 'commit'>;
    // null where the package document names none.
    proof_system: { name: ProofSystemIdentity['name']; method_version: ProofSystemIdentity['methodVersion']; } | null;
  };
};

type CargoIndexRecordYank = {
  t: 'yank';
  vers: Version;
  reason: string;
};

type CargoIndexRecord = CargoIndexRecordVersion | CargoIndexRecordYank;

// Empty for a version that does not stand in the index.
const buildVersionRecords = (params: {
  name: PackageName;
  entry: PackageVersion;
  archive: CargoArchive | null;
  origin: CargoIndexOrigin;
}): CargoIndexRecord[] =>
{
  const check = findCountingCheck(params.entry, null);

  if (
    params.entry.state !== 'published'
    || check?.state !== 'accepted'
    || params.archive === null
    || !indexedVersionSchema.safeParse(params.entry.version).success
    || params.archive.internalCrateNames.some((name) => splitInternalCrateName(name).packageName !== params.name)
  )
  {
    return [];
  }

  const versionRecord: CargoIndexRecordVersion = {
    t: 'version',
    vers: params.entry.version,
    url: `${params.origin}${buildArchivePath('cargoArchive', [params.name, params.entry.version])}`,
    sha256: integrityToHexDigest(params.archive.integrity),
    size: params.archive.sizeBytes,
    // In the one order cargo-rattle takes.
    crates: [params.name, ...params.archive.internalCrateNames].toSorted(compareCodeUnits),
    requires: Object.fromEntries(listSortedPackageEntries(params.archive.requires)),
    license: params.entry.license,
    // The field that rattlebell adds to the format, which docs/cargo-index.md explains.
    rattlebell_check: {
      state: check.state,
      compiler: {
        distribution: check.compiler.distribution,
        version: check.compiler.version,
        commit: check.compiler.commit,
      },
      proof_system: check.proofSystem === undefined
        ? null
        : { name: check.proofSystem.name, method_version: check.proofSystem.methodVersion },
    },
  };

  if (params.entry.yank === null)
  {
    return [versionRecord];
  }

  const yankRecord: CargoIndexRecordYank = {
    t: 'yank',
    vers: params.entry.version,
    reason: formatYankReason(params.entry.yank.message),
  };

  return [versionRecord, yankRecord];
};

// The file at buildCargoIndexPath, one record per line. null when no version stands in the index: the server answers
// 404 then, since cargo-rattle refuses an empty file.
export const buildCargoIndexText = (params: {
  document: PackageDocument;
  // A version whose ZIP is missing or refused by cargoArchiveSchema has no entry here and stays out of the index.
  archives: ReadonlyMap<Version, CargoArchive>;
  origin: CargoIndexOrigin;
}): string | null =>
{
  if (!indexedNameSchema.safeParse(params.document.name).success)
  {
    return null;
  }

  const records = params.document.versions
    .toSorted((left, right) => compareVersions(left.version, right.version))
    .flatMap((entry) =>
    {
      return buildVersionRecords({
        name: params.document.name,
        entry: entry,
        archive: params.archives.get(entry.version) ?? null,
        origin: params.origin,
      });
    });

  return records.length === 0 ? null : records.map((record) => `${JSON.stringify(record)}\n`).join('');
};
