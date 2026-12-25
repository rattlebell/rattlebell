import { minVersion } from 'semver';
import { z } from 'zod';

import type { IndexDocument, IndexVersion } from './index-document.ts';

import { compareCodeUnits } from './code-unit-order.ts';
import { cargoIndexOrigin, cargoIndexRoutes } from './routes/cargo-index.ts';

const ownersSchema = z.array(
  z.object({ id: z.int().positive(), login: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/u) }),
)
  .min(1);
export type CargoOwner = z.infer<typeof ownersSchema>[number];
export type CargoArchive = { sha256: string; size: number; rattle?: string; };
type Release = Pick<IndexVersion, 'state' | 'version' | 'dependencies' | 'publishedAt' | 'license' | 'yank'>;

export const cargoVersionPattern = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/u;
export const isCargoName = (name: string): boolean =>
  name.length >= 3 && name.length <= 32 && !/^(?:rattle|cargo|antt|con|aux|nul|prn|com\d|lpt\d)$/u.test(name);
export const cargoRequires = (dependencies: Release['dependencies']): Record<string, string> =>
{
  const entries = Object.entries(dependencies).toSorted(([a], [b]) => compareCodeUnits(a, b));
  if (entries.length > 32)
  {
    throw new Error('Too many dependencies for the index.');
  }
  return Object.fromEntries(entries.map(([name, range]) =>
  {
    const minimum = minVersion(range);
    if (!minimum || !cargoVersionPattern.test(minimum.version) || !isCargoName(name))
    {
      throw new Error(`Cannot index ${name} ${range}`);
    }
    return [name, minimum.version];
  }));
};

export const isCargoRelease = (release: Release, now: number): boolean =>
  release.state === 'published' && now - Date.parse(release.publishedAt) >= 72 * 60 * 60 * 1000;

type PackageFile = { listed: string[]; text: string; omitted: string[]; };

export const buildCargoIndex = (params: {
  document: Pick<IndexDocument, 'name'> & { versions: Release[]; };
  owners: CargoOwner[];
  now: number;
  origin: string;
  available: (name: string, version: string) => boolean;
  archive: (release: Release) => CargoArchive;
  // Only the last file emitted for this package, persisted by the registry.
  previous?: string;
}): PackageFile =>
{
  const { name, versions } = params.document;
  const omitted: string[] = [];
  if (!isCargoName(name))
  {
    return { listed: [], text: '', omitted: [name] };
  }
  const eligible = versions.filter((v) => isCargoRelease(v, params.now)).toSorted((a, b) =>
    Date.parse(a.publishedAt) - Date.parse(b.publishedAt) || compareCodeUnits(a.version, b.version)
  );
  let text = params.previous ?? '';
  if (!eligible.length && !text)
  {
    return { listed: [], text, omitted };
  }
  const origin = cargoIndexOrigin(params.origin);
  const github = ownersSchema.parse(params.owners).toSorted((a, b) => a.id - b.id);
  if (
    new Set(github.map((o) => o.id)).size !== github.length
    || new Set(github.map((o) => o.login.toLowerCase())).size !== github.length
  )
  {
    throw new Error('Duplicate owner.');
  }
  const states = new Map<string, string | null>();
  let owners = '';
  for (const line of text.trimEnd().split('\n').filter(Boolean))
  {
    const record = JSON.parse(line) as { t: string; vers: string; reason: string; };
    if (record.t === 'owners')
    {
      owners = line;
    }
    else
    {
      states.set(record.vers, record.t === 'yank' ? record.reason : null);
    }
  }
  const append = (record: object): void =>
  {
    const line = JSON.stringify(record);
    if (new TextEncoder().encode(line).length > 4096)
    {
      throw new Error('Index record too large.');
    }
    text += line + '\n';
  };
  const current = { t: 'owners', github };
  if (JSON.stringify(current) !== owners)
  {
    append(current);
  }
  for (const release of eligible)
  {
    const { version: vers, license, yank } = release;
    if (!states.has(vers))
    {
      try
      {
        const requires = cargoRequires(release.dependencies);
        for (const [dependency, minimum] of Object.entries(requires))
        {
          if (!params.available(dependency, minimum))
          {
            throw new Error(`Missing ${dependency}@${minimum}`);
          }
        }
        if (!cargoVersionPattern.test(vers) || license.length > 128)
        {
          throw new Error('Unsupported version or license');
        }
        const { sha256, size, rattle } = params.archive(release);
        const url = new URL(cargoIndexRoutes.archive.path(name, vers), origin);
        if (
          (rattle !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(rattle))
          || !/[a-f0-9]{64}/u.test(sha256) || sha256.length !== 64 || !Number.isSafeInteger(size) || size < 22
          || size > 32 * 1024 * 1024
        )
        {
          throw new Error(`Invalid index version or archive for ${name}@${vers}`);
        }
        append({
          t: 'version',
          vers,
          url: url.href,
          sha256,
          size,
          crates: [name],
          requires,
          rattle,
          license,
        });
      }
      catch (error)
      {
        omitted.push(`${name}@${vers}: ${String(error)}`);
        continue;
      }
    }
    const before = states.get(vers) ?? null;
    const message = yank?.message.trim();
    const reason = yank === null
      ? null
      : message && Array.from(message).length <= 280 && /^[ -~]+$/u.test(message)
      ? message
      : 'Yanked by the publisher';
    if (before !== reason)
    {
      if (before !== null)
      {
        append({ t: 'unyank', vers });
      }
      if (reason !== null)
      {
        append({ t: 'yank', vers, reason });
      }
    }
    states.set(vers, reason);
  }
  if (new TextEncoder().encode(text).length > 1048576)
  {
    throw new Error('Index file too large.');
  }
  return { listed: Array.from(states.keys()), text: states.size ? text : '', omitted };
};
