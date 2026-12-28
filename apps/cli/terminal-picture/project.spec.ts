import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createTemporaryFolder } from '../src/testing/temporary-folder.ts';
import { createSessionProject } from './project.ts';

const manifest = { name: 'example_shout', version: '0.1.1', description: 'A shout.', license: 'Apache-2.0' };

describe('createSessionProject', () =>
{
  it('copies the example without what bell left in it and without its dependencies', async () =>
  {
    const exampleFolder = await createTemporaryFolder();
    const projectFolder = await createTemporaryFolder();
    const exampleManifest = { ...manifest, dependencies: { example_greeting: '^0.1.1' } };

    await writeFile(join(exampleFolder, 'rattlebell.json'), JSON.stringify(exampleManifest));
    await writeFile(join(exampleFolder, 'rattlebell.lock'), '{}');
    await mkdir(join(exampleFolder, '.rattlebell', 'crates'), { recursive: true });
    await mkdir(join(exampleFolder, 'src'));
    await writeFile(join(exampleFolder, 'src', 'lib.rs'), 'fn shout() {}\n');

    await createSessionProject(exampleFolder, projectFolder);

    expect((await readdir(projectFolder)).toSorted()).toEqual(['rattlebell.json', 'src']);
    expect(await readFile(join(projectFolder, 'src', 'lib.rs'), 'utf8')).toBe('fn shout() {}\n');
    expect(JSON.parse(await readFile(join(projectFolder, 'rattlebell.json'), 'utf8'))).toEqual(manifest);
  });

  it('throws the message of a manifest that does not load', async () =>
  {
    const exampleFolder = await createTemporaryFolder();
    const projectFolder = await createTemporaryFolder();

    await expect(createSessionProject(exampleFolder, projectFolder)).rejects.toThrow('holds no rattlebell.json');
  });
});
