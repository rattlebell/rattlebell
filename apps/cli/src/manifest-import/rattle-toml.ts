import type { BellResult } from '@rattlebell/contract/errors';

import { z } from 'zod';

import type { KeyStatement, NearKeys } from './foreign-keys.ts';
import type { ForeignFiles, ForeignKey } from './foreign-package.ts';

import { parseCompanionDocument } from './foreign-documents.ts';
import { listForeignKeys } from './foreign-keys.ts';

// rattle.toml, which holds the metadata of a package beside the Rattle.json or the BUILD.bazel that names its crates.
export const RATTLE_TOML_FILE_NAME = 'rattle.toml';

// An empty text states nothing.
export const optionalTextSchema = z.string().optional().transform((text) => text || null);

const rattleTomlSchema = z.object({
  package: z.object({
    name: optionalTextSchema,
    version: optionalTextSchema,
    description: optionalTextSchema,
    license: optionalTextSchema,
    repository: optionalTextSchema,
  }).optional(),
});

const nearKeys: NearKeys = { 'proof': 'proof', 'package.proved': 'proof' };

type RattleTomlField = 'name' | 'version' | 'description' | 'license' | 'repository';

export type RattleToml = {
  statements: Record<RattleTomlField, KeyStatement>;
  foreignKeys: ForeignKey[];
};

// Without the file every field is null.
export const readRattleToml = (files: ForeignFiles): BellResult<RattleToml> =>
{
  const document = parseCompanionDocument({
    files: files,
    fileName: RATTLE_TOML_FILE_NAME,
    schema: rattleTomlSchema,
  });

  if (!document.success)
  {
    return document;
  }

  const file = document.value?.file.path ?? RATTLE_TOML_FILE_NAME;
  const buildStatement = (field: RattleTomlField): KeyStatement =>
  {
    return { file: file, key: `package.${field}`, value: document.value?.value.package?.[field] ?? null };
  };

  return {
    success: true,
    value: {
      statements: {
        name: buildStatement('name'),
        version: buildStatement('version'),
        description: buildStatement('description'),
        license: buildStatement('license'),
        repository: buildStatement('repository'),
      },
      foreignKeys: document.value === null ? [] : listForeignKeys({
        file: file,
        input: document.value.input,
        output: document.value.value,
        nearKeys: nearKeys,
      }),
    },
  };
};
