import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import { cargoRequires, cargoVersionPattern, isCargoName } from '@rattlebell/contract/cargo-index';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import type { BellError } from '@rattlebell/contract/errors';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import type { PublishedManifest } from '@rattlebell/contract/manifest';
import { listSortedPackageNames } from '@rattlebell/contract/names';
import { RATTLE_STD_CRATE } from '@rattlebell/contract/rattle-library';
import { zipSync } from 'fflate';

import {
  admitArchiveEntry,
  createArchiveLedger,
  getDecompressedMaxBytes,
  LEGAL_FILE_NAME_PATTERN,
  packageArchiveRules,
  parsePublishedManifestText,
} from './rules.ts';
import { walkArchive } from './walk.ts';

export type CargoZip = {
  manifest: PublishedManifest;
  bytes: Uint8Array;
  sha256: string;
  size: number;
  rattle: string;
};

export const buildCargoArchive = async (source: Uint8Array, rattle: string): Promise<CargoZip> =>
{
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(rattle))
  {
    throw new Error('Invalid Rattle commit.');
  }
  const ledger = createArchiveLedger();
  const files = new Map<string, Uint8Array>();
  let text = '';
  const { limits, compression } = packageArchiveRules;
  const result = await walkArchive<void, BellError>({
    source: Readable.from([source]),
    compression,
    limits: { compressedMaxBytes: limits.compressedMaxBytes, decompressedMaxBytes: getDecompressedMaxBytes(limits) },
    visitor: {
      decideEntry(entry)
      {
        const refusal = admitArchiveEntry(entry, ledger, packageArchiveRules);
        if (refusal)
        {
          return { kind: 'refuse', refusal };
        }
        const allowed = entry.path === MANIFEST_FILE_NAME || LEGAL_FILE_NAME_PATTERN.test(entry.path)
          || /^(?:src|specs|lemmas|proofs)\/.+\.(?:rt|rs|antt)$/u.test(entry.path);
        return { kind: entry.kind === 'file' && allowed ? 'read' : 'skip' };
      },
      takeEntryBytes(entry, bytes)
      {
        if (entry.path === MANIFEST_FILE_NAME)
        {
          text = bytes.toString('utf8');
        }
        else
        {
          files.set(entry.path, bytes);
        }
        return 'continue';
      },
      finish: () => undefined,
    },
  });
  if (!result.success)
  {
    throw new Error(JSON.stringify(result.failure));
  }
  const parsed = parsePublishedManifestText(text);
  if (!parsed.success)
  {
    throw new Error(parsed.error.message);
  }
  const manifest = parsed.value;
  const { name, version, dependencies, root } = manifest;
  if (!isCargoName(name) || !cargoVersionPattern.test(version))
  {
    throw new Error('Unsupported index name or version.');
  }
  const roots = Array.from(files.keys()).filter((path) => /^src\/(?:main|lib)\.(?:rs|rt)$/u.test(path));
  if (roots.length !== 1 || !files.has(root) || !/^src\/(?:main|lib)\.(?:rs|rt)$/u.test(root))
  {
    throw new Error(`Unsupported crate root ${root}`);
  }
  const prefix = `${name}-${version}/`;
  const deps = [RATTLE_STD_CRATE, ...listSortedPackageNames(dependencies)];
  const metadata = {
    name,
    version,
    rattle,
    requires: cargoRequires(dependencies),
    crates: { [name]: { path: name, deps } },
  };
  const entries = new Map<string, Uint8Array>([[prefix + 'Rattle.json', Buffer.from(JSON.stringify(metadata) + '\n')]]);
  for (const [path, bytes] of files)
  {
    const full = prefix + (LEGAL_FILE_NAME_PATTERN.test(path) ? path : name + '/' + path);
    const parts = full.split('/');
    if (
      full.length > 200 || parts.length > 18
      || parts.some((part) =>
        part.length > 64 || part.endsWith('.')
        || /^(?:build|workspace|(?:build|workspace|module|repo)\.bazel|.*\.bzl)$/iu.test(part)
        || !/^[a-zA-Z0-9_.-]+$/u.test(part) || /^(?:aux|con|prn|nul|com\d|lpt\d)(?:\.|$)/iu.test(part)
      )
    )
    {
      throw new Error(`Unsupported archive path ${path}`);
    }
    entries.set(full, bytes);
  }
  if (entries.size > 10000)
  {
    throw new Error('Too many files for the index.');
  }
  const sorted = Array.from(entries).sort(([a], [b]) => compareCodeUnits(a, b));
  // ZIP stores local calendar fields. Construct the same wall time in every zone.
  const bytes = zipSync(Object.fromEntries(sorted), { level: 0, mtime: new Date(2000, 0, 1, 12) });
  if (bytes.length > 32 * 1024 * 1024)
  {
    throw new Error('Archive too large for the index.');
  }
  return { bytes, manifest, rattle, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};
