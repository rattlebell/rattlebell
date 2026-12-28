import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import manifestJsonSchema from '@rattlebell/contract/schema/rattlebell.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';

type JsonSchemaNode = {
  // Read by no code: TypeScript's weak type check rejects a schema node with no key in common with this type.
  type?: string | undefined;
  description?: string | undefined;
  properties?: Record<string, JsonSchemaNode> | undefined;
  additionalProperties?: boolean | JsonSchemaNode | undefined;
  anyOf?: JsonSchemaNode[] | undefined;
};

type DescribedKey = {
  // From the root of the manifest, such as proof.axioms.
  path: string;
  // The top-level key of the path, which names its section of docs/manifest.md.
  sectionName: string;
  description: string | null;
};

// parentPath holds the keys from the root of the manifest down to node.
const listDescribedKeys = (node: JsonSchemaNode, parentPath: string[]): DescribedKey[] =>
{
  const ownKeys = Object.entries(node.properties ?? {}).flatMap(([key, property]) =>
  {
    const keyPath = [...parentPath, key];
    // The first key of the path, which is the key itself at the top level.
    const sectionName = parentPath[0] ?? key;

    return [
      { path: keyPath.join('.'), sectionName: sectionName, description: property.description ?? null },
      ...listDescribedKeys(property, keyPath),
    ];
  });
  const entryNodes = typeof node.additionalProperties === 'object' ? [node.additionalProperties] : [];
  const innerKeys = [...entryNodes, ...node.anyOf ?? []].flatMap((inner) => listDescribedKeys(inner, parentPath));

  return [...ownKeys, ...innerKeys];
};

const describedKeys = listDescribedKeys(manifestJsonSchema, []);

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
