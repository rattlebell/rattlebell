import type { BellResult } from '@rattlebell/contract/errors';
import type { Range } from '@rattlebell/contract/versions';

import { getFileName } from '@rattlebell/contract/file-name';
import { buildGithubRepositoryUrl } from '@rattlebell/contract/site';
import { z } from 'zod';

import type { KeyStatement, NearKeys } from './foreign/keys.ts';
import type { ForeignFiles, ForeignKey } from './foreign/package.ts';

import { optionalTextSchema, parseCompanionDocument } from './foreign/documents.ts';
import { listForeignKeys } from './foreign/keys.ts';
import { toCrateName } from './foreign/names.ts';
import { minimumVersionToRange, rattleryRequirementToRange } from './foreign/ranges.ts';

export const RATTLERY_MANIFEST_FILE_NAME = 'rattlery.json';
export const RATTLERY_CONFIG_FILE_NAME = 'rtly.toml';
const GITHUB_HOST = 'github.com';

const manifestSchema = z.object({
  name: optionalTextSchema,
  version: optionalTextSchema,
  description: optionalTextSchema,
  license: optionalTextSchema,
  keywords: z.array(z.string()).default([]),
  deps: z.array(z.object({ name: z.string(), version: z.string() })).default([]),
});

const configSchema = z.object({ dependencies: z.array(z.string()).default([]) });

const manifestNearKeys: NearKeys = { toolchain: 'rattle' };
const configNearKeys: NearKeys = { toolchain: 'rattle', cooldown_hours: 'minimumReleaseAgeHours' };

export type RattleryDependency = {
  // In full, such as github.com/acme/widgets.
  address: string;
  requirement: string | null;
  range: Range | null;
  // The entries that name it, which count as keys without use where the crate does not need it.
  entryKeys: ForeignKey[];
};

export type RattleryPackage = {
  // As rattlery.json writes it.
  name: KeyStatement;
  // The name in full; null where no rattlery.json gives one.
  address: string | null;
  version: KeyStatement;
  description: KeyStatement;
  license: KeyStatement;
  keywords: string[];
  dependencies: RattleryDependency[];
  foreignKeys: ForeignKey[];
};

// A name without a host is one of GitHub, as Rattlery reads its older names.
const toFullAddress = (name: string): string =>
{
  const parts = name.split('/');

  return parts.length === 2 && !parts[0]?.includes('.') ? `${GITHUB_HOST}/${name}` : name;
};

// The names Rattlery gives the Bazel module of a package: the one of its full address, and the one of the older name.
export const listAddressModuleNames = (address: string): [string, ...string[]] =>
{
  const parts = address.split('/').map((part) => part.replaceAll('_', '__'));
  const moduleName = `rtly_${parts.join('_')}`;

  return parts[0] === GITHUB_HOST ? [moduleName, `rtly_${parts.slice(1).join('_')}`] : [moduleName];
};

export const getAddressCrateName = (address: string): string =>
{
  return toCrateName(getFileName(address));
};

// null for a name that is no address.
export const buildAddressRepositoryUrl = (address: string): string | null =>
{
  const [host, owner, name] = address.split('/');

  if (host === undefined || owner === undefined || name === undefined)
  {
    return null;
  }

  // What follows a repository of GitHub is a folder in it, while the groups of other hosts nest.
  return host === GITHUB_HOST
    ? buildGithubRepositoryUrl({ owner: owner, name: name })
    : `https://${address}`;
};

// rtly.toml holds the range a user chose, and rattlery.json the oldest version of the same package.
const mergeDependencies = (entries: RattleryDependency[]): RattleryDependency[] =>
{
  const dependencies = new Map<string, RattleryDependency>();

  for (const entry of entries)
  {
    const known = dependencies.get(entry.address);

    if (known === undefined)
    {
      dependencies.set(entry.address, { ...entry, entryKeys: [...entry.entryKeys] });
      continue;
    }

    known.entryKeys.push(...entry.entryKeys);

    if (known.requirement === null)
    {
      known.requirement = entry.requirement;
      known.range = entry.range;
    }
  }

  return [...dependencies.values()];
};

export const readRattlery = (files: ForeignFiles): BellResult<RattleryPackage> =>
{
  const manifest = parseCompanionDocument({
    files: files,
    fileName: RATTLERY_MANIFEST_FILE_NAME,
    schema: manifestSchema,
  });

  if (!manifest.success)
  {
    return manifest;
  }

  const config = parseCompanionDocument({ files: files, fileName: RATTLERY_CONFIG_FILE_NAME, schema: configSchema });

  if (!config.success)
  {
    return config;
  }

  const manifestPath = manifest.value.file.path;
  const configPath = config.value.file.path;
  const configEntries = config.value.value.dependencies.map((entry, index): RattleryDependency =>
  {
    const separatorIndex = entry.indexOf('@');
    const requirement = separatorIndex === -1 ? null : entry.slice(separatorIndex + 1);

    return {
      address: toFullAddress(separatorIndex === -1 ? entry : entry.slice(0, separatorIndex)),
      requirement: requirement,
      range: requirement === null ? null : rattleryRequirementToRange(requirement),
      entryKeys: [{ file: configPath, key: `dependencies.${index}`, value: entry, nearKey: null }],
    };
  });
  const manifestEntries = manifest.value.value.deps.map((entry, index): RattleryDependency =>
  {
    return {
      address: toFullAddress(entry.name),
      requirement: entry.version,
      range: minimumVersionToRange(entry.version),
      entryKeys: [{ file: manifestPath, key: `deps.${index}`, value: entry, nearKey: null }],
    };
  });
  const buildStatement = (field: 'name' | 'version' | 'description' | 'license'): KeyStatement =>
  {
    return { file: manifestPath, key: field, value: manifest.value.value[field] };
  };
  const { name } = manifest.value.value;

  return {
    success: true,
    value: {
      name: buildStatement('name'),
      address: name === null ? null : toFullAddress(name),
      version: buildStatement('version'),
      description: buildStatement('description'),
      license: buildStatement('license'),
      keywords: manifest.value.value.keywords,
      dependencies: mergeDependencies([...configEntries, ...manifestEntries]),
      foreignKeys: [
        ...listForeignKeys({
          file: manifestPath,
          input: manifest.value.input,
          output: manifest.value.value,
          nearKeys: manifestNearKeys,
        }),
        ...listForeignKeys({
          file: configPath,
          input: config.value.input,
          output: config.value.value,
          nearKeys: configNearKeys,
        }),
      ],
    },
  };
};
