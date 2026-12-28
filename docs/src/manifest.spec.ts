import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import manifestJsonSchema from '@rattlebell/contract/schema/rattlebell.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';

type JsonSchemaNode = {
  type?: string | undefined;
  description?: string | undefined;
  properties?: Record<string, JsonSchemaNode> | undefined;
  additionalProperties?: boolean | JsonSchemaNode | undefined;
  anyOf?: JsonSchemaNode[] | undefined;
};

type DescribedKey = {
  // From the root of the manifest, such as proof.axioms.
  path: string;
  description: string | null;
};

const listDescribedKeys = (node: JsonSchemaNode, path: string): DescribedKey[] =>
{
  const ownKeys = Object.entries(node.properties ?? {}).flatMap(([key, property]) =>
  {
    const keyPath = `${path}.${key}`;

    return [{ path: keyPath, description: property.description ?? null }, ...listDescribedKeys(property, keyPath)];
  });
  const entryNodes = typeof node.additionalProperties === 'object' ? [node.additionalProperties] : [];
  const innerKeys = [...entryNodes, ...node.anyOf ?? []].flatMap((inner) => listDescribedKeys(inner, path));

  return [...ownKeys, ...innerKeys];
};

const topLevelProperties: Record<string, JsonSchemaNode> = manifestJsonSchema.properties;

const describedKeys = Object.entries(topLevelProperties).flatMap(([sectionName, property]) =>
{
  return [
    { path: sectionName, description: property.description ?? null },
    ...listDescribedKeys(property, sectionName),
  ].map((describedKey) => ({ ...describedKey, sectionName: sectionName }));
});

const loadKeySection = async (sectionName: string): Promise<string> =>
{
  const page = await readFile(join(import.meta.dirname, '..', 'manifest.md'), 'utf8');
  const [, section] = page.split(`\n### ${sectionName}\n`);

  if (section === undefined)
  {
    throw new Error(`docs/manifest.md has no section ${sectionName}.`);
  }

  return section.split(/\n##+ /u)[0] ?? '';
};

describe('docs/manifest.md', () =>
{
  it('is held for the nested keys too', () =>
  {
    expect(describedKeys.map((key) => key.path)).toEqual(expect.arrayContaining([
      'proof.proved',
      'proof.unprovedModules',
      'proof.axioms',
      'dependencies.path',
      'dependencies.version',
    ]));
  });

  it.each(describedKeys)('holds the description an editor shows for $path, word for word', async (key) =>
  {
    expect(key.description).not.toBeNull();
    expect(await loadKeySection(key.sectionName)).toContain(key.description);
  });
});
