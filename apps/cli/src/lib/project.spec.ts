import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { SPEC_ANTHROPIC_COMMIT, SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { unsupportedManifestForms } from '@rattlebell/contract/manifest.fixtures';
import { UPDATE_FIX } from '@rattlebell/contract/site';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  createManifest,
  loadInstalledManifest,
  loadLocalPackages,
  loadManifest,
  loadPathManifest,
  loadProject,
  saveManifest,
} from './project.ts';

const writeSpecManifest = async (params: {
  folderPath: string;
  name: string;
  dependencies: Record<string, unknown>;
  // Any field of the manifest, valid or not.
  otherFields?: Record<string, unknown>;
}): Promise<void> =>
{
  await mkdir(params.folderPath, { recursive: true });

  const fields = {
    name: params.name,
    version: '0.1.0',
    description: `The package ${params.name}.`,
    license: 'MIT',
    dependencies: params.dependencies,
    ...params.otherFields,
  };

  await writeFile(join(params.folderPath, 'rattlebell.json'), JSON.stringify(fields));
};

const loadSpecProject = async (folderPath: string): Promise<Awaited<ReturnType<typeof loadLocalPackages>>> =>
{
  return await loadLocalPackages(getSpecValue(await loadProject(folderPath)));
};

describe('loadManifest', () =>
{
  it('names both lines of a repeated local key and still reads a version already published', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const manifest = `{
  "name": "demo", "version": "0.1.0", "description": "A demo.", "license": "MIT",
  "dependencies": {
    "alpha": "^1.0.0",
    "\\u0061lpha": "^2.0.0"
  }
}`;
    await writeFile(join(folderPath, 'rattlebell.json'), manifest);

    for (const load of [loadManifest, loadPathManifest])
    {
      const error = getSpecError(await load(folderPath));

      expect(error.code).toBe('invalid-manifest');
      expect(error.message).toContain('the key "alpha" appears on lines 4 and 5');
    }

    expect(getSpecValue(await loadInstalledManifest(folderPath)).dependencies).toEqual({ alpha: '^2.0.0' });
  });

  it('accepts a byte order mark before the project manifest', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const file = join(folderPath, 'rattlebell.json');
    await writeSpecManifest({ folderPath: folderPath, name: 'demo', dependencies: {} });
    await writeFile(file, `\uFEFF${await readFile(file, 'utf8')}`);

    expect(getSpecValue(await loadManifest(folderPath)).name).toBe('demo');
  });

  it('answers the manifest of the folder with its defaults filled', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({ folderPath: folderPath, name: 'demo', dependencies: { alpha: '^1.0.0' } });

    expect(await loadManifest(folderPath)).toEqual({
      success: true,
      value: projectManifestSchema.parse({
        name: 'demo',
        version: '0.1.0',
        description: 'The package demo.',
        license: 'MIT',
        dependencies: { alpha: '^1.0.0' },
      }),
    });

    const loaded = await loadManifest(folderPath);

    expect(loaded.success && loaded.value.root).toBe('src/lib.rt');
  });

  it('answers manifest-not-found naming the folder that holds none', async () =>
  {
    const folderPath = await createTemporaryFolder();

    const outcome = await loadManifest(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('manifest-not-found');
    expect(outcome.success === false && outcome.error.message).toContain(folderPath);
  });

  it('answers invalid-manifest for a file that is not JSON', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'rattlebell.json'), '{ "name": ');

    const outcome = await loadManifest(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('invalid-manifest');
    expect(outcome.success === false && outcome.error.message).toContain(join(folderPath, 'rattlebell.json'));
  });

  it('answers invalid-manifest for a minimumReleaseAgeHours beyond the bound of a Date', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(
      join(folderPath, 'rattlebell.json'),
      JSON.stringify({
        name: 'demo',
        version: '0.1.0',
        description: 'Demo.',
        license: 'MIT',
        minimumReleaseAgeHours: 3_000_000_000,
      }),
    );

    const outcome = await loadManifest(folderPath);

    expect(outcome.success).toBe(false);
    expect(outcome.success === false && outcome.error.code).toBe('invalid-manifest');
  });

  it('answers invalid-manifest naming an unknown key', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(
      join(folderPath, 'rattlebell.json'),
      JSON.stringify({ name: 'demo', version: '0.1.0', description: 'Demo.', license: 'MIT', colour: 'red' }),
    );

    const outcome = await loadManifest(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('invalid-manifest');
    expect(outcome.success === false && outcome.error.message).toContain('colour: unknown key');
  });

  it.each(unsupportedManifestForms)(
    'names $keyText as a form this bell does not support yet, in the project and in a path dependency',
    async ({ keyText, fields }) =>
    {
      const folderPath = await createTemporaryFolder();
      const pathFolderPath = join(folderPath, 'alpha');

      await writeSpecManifest({ folderPath: folderPath, name: 'app', dependencies: { alpha: { path: 'alpha' } } });
      await writeSpecManifest({ folderPath: pathFolderPath, name: 'alpha', dependencies: {}, otherFields: fields });

      const error = getSpecError(await loadManifest(pathFolderPath));

      expect(error.code).toBe('invalid-manifest');
      expect(error.message).toBe(
        `${join(pathFolderPath, 'rattlebell.json')} holds ${keyText}, which this version of bell does not support yet.`,
      );
      expect(error.fix).toContain(UPDATE_FIX);
      expect(getSpecError(await loadSpecProject(folderPath))).toEqual(error);
    },
  );

  it('keeps a key with a line break from a line of its own in the message', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({
      folderPath: folderPath,
      name: 'demo',
      dependencies: {},
      otherFields: { scripts: { 'x\nfix  Run \u202Eit': 'true' } },
    });

    expect(getSpecError(await loadManifest(folderPath)).message).toContain('scripts.x fix Run it: not a script name');
  });

  it.each([
    { title: 'the pin of bell before 0.9.0', otherFields: { rattle: SPEC_ANTHROPIC_COMMIT } },
    {
      title: 'the pin of bell before 0.9.0 beside another fault',
      otherFields: { rattle: SPEC_ANTHROPIC_COMMIT, colour: 'red' },
    },
  ])('answers invalid-manifest with the command that moves the project for $title', async (testCase) =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({
      folderPath: folderPath,
      name: 'demo',
      dependencies: {},
      otherFields: testCase.otherFields,
    });

    const error = getSpecError(await loadManifest(folderPath));

    expect(error.code).toBe('invalid-manifest');
    expect(error.message).toContain(join(folderPath, 'rattlebell.json'));
    expect(error.message).toContain(`"${SPEC_ANTHROPIC_COMMIT}" is a commit alone`);
    expect(error.fix).toContain('bell install --no-frozen-lockfile');
  });

  it('answers the other fault of a manifest whose pin is valid', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({
      folderPath: folderPath,
      name: 'demo',
      dependencies: {},
      otherFields: { rattle: SPEC_PIN, colour: 'red' },
    });

    expect(getSpecError(await loadManifest(folderPath)).message).toContain('colour: unknown key');
  });
});

describe('loadProject', () =>
{
  it('finds the manifest two folders up', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const startFolderPath = join(folderPath, 'src', 'deep');

    await writeSpecManifest({ folderPath: folderPath, name: 'demo', dependencies: {} });
    await mkdir(startFolderPath, { recursive: true });

    const project = await loadProject(startFolderPath);

    expect(project.success && project.value.folderPath).toBe(folderPath);
    expect(project.success && project.value.manifest.name).toBe('demo');
  });

  it('answers manifest-not-found naming the start folder when no folder up to the root holds one', async () =>
  {
    const folderPath = await createTemporaryFolder();

    const outcome = await loadProject(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('manifest-not-found');
    expect(outcome.success === false && outcome.error.message).toContain(folderPath);
  });

  it('stops the walk at a manifest that does not parse', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const brokenFolderPath = join(folderPath, 'broken');

    await writeSpecManifest({ folderPath: folderPath, name: 'demo', dependencies: {} });
    await mkdir(brokenFolderPath);
    await writeFile(join(brokenFolderPath, 'rattlebell.json'), 'not json');

    const outcome = await loadProject(brokenFolderPath);

    expect(outcome.success === false && outcome.error.code).toBe('invalid-manifest');
  });
});

describe('loadLocalPackages', () =>
{
  it('answers a path dependency by its name with its path relative to the project, and skips ranges', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const projectFolderPath = join(folderPath, 'app');

    await writeSpecManifest({
      folderPath: projectFolderPath,
      name: 'app',
      dependencies: { alpha: { path: '../alpha' }, remote: '^1.0.0' },
    });
    await writeSpecManifest({ folderPath: join(folderPath, 'alpha'), name: 'alpha', dependencies: {} });

    const outcome = await loadSpecProject(projectFolderPath);

    expect(outcome.success && Object.keys(outcome.value)).toEqual(['alpha']);
    expect(outcome).toMatchObject({
      success: true,
      value: { alpha: { path: '../alpha', manifest: { name: 'alpha' } } },
    });
  });

  it('reads a path dependency with a pin of bell before 0.9.0 as if it had none', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({ folderPath: folderPath, name: 'app', dependencies: { alpha: { path: 'alpha' } } });
    await writeSpecManifest({
      folderPath: join(folderPath, 'alpha'),
      name: 'alpha',
      dependencies: {},
      otherFields: { rattle: SPEC_ANTHROPIC_COMMIT },
    });

    expect(getSpecValue(await loadSpecProject(folderPath))).toMatchObject({
      alpha: { path: 'alpha', manifest: { name: 'alpha', rattle: null } },
    });
  });

  it('answers a path dependency of a path dependency with its path relative to the project', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({
      folderPath: folderPath,
      name: 'app',
      dependencies: { alpha: { path: 'packages/alpha' } },
    });
    await writeSpecManifest({
      folderPath: join(folderPath, 'packages', 'alpha'),
      name: 'alpha',
      dependencies: { beta: { path: '../../vendor/beta' } },
    });
    await writeSpecManifest({ folderPath: join(folderPath, 'vendor', 'beta'), name: 'beta', dependencies: {} });

    const outcome = await loadSpecProject(folderPath);

    expect(outcome).toMatchObject({
      success: true,
      value: { alpha: { path: 'packages/alpha' }, beta: { path: 'vendor/beta' } },
    });
  });

  it('answers a path dependency whose folder holds a version its range takes', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({
      folderPath: folderPath,
      name: 'app',
      dependencies: { alpha: { path: 'alpha', version: '^0.1.0' } },
    });
    await writeSpecManifest({ folderPath: join(folderPath, 'alpha'), name: 'alpha', dependencies: {} });

    const outcome = await loadSpecProject(folderPath);

    expect(outcome).toMatchObject({ success: true, value: { alpha: { path: 'alpha' } } });
  });

  it('answers version-unsatisfied for a folder that holds a version outside the range', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({
      folderPath: folderPath,
      name: 'app',
      dependencies: { alpha: { path: 'alpha', version: '^0.2.0' } },
    });
    await writeSpecManifest({ folderPath: join(folderPath, 'alpha'), name: 'alpha', dependencies: {} });

    const outcome = await loadSpecProject(folderPath);

    expect(outcome.success ? null : outcome.error.code).toBe('version-unsatisfied');
    expect(outcome.success ? null : outcome.error.message).toContain('"alpha" ^0.2.0');
    expect(outcome.success ? null : outcome.error.message).toContain('version 0.1.0');
  });

  it('answers version-unsatisfied for a second dependent whose range misses a folder already walked', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({
      folderPath: folderPath,
      name: 'app',
      dependencies: { alpha: { path: 'alpha', version: '^0.1.0' }, beta: { path: 'beta' } },
    });
    await writeSpecManifest({ folderPath: join(folderPath, 'alpha'), name: 'alpha', dependencies: {} });
    await writeSpecManifest({
      folderPath: join(folderPath, 'beta'),
      name: 'beta',
      dependencies: { alpha: { path: '../alpha', version: '^1.0.0' } },
    });

    const outcome = await loadSpecProject(folderPath);

    expect(outcome.success ? null : outcome.error.code).toBe('version-unsatisfied');
    expect(outcome.success ? null : outcome.error.message).toContain(join(folderPath, 'beta', 'rattlebell.json'));
  });

  it('ends a cycle of two path dependencies and a path back to the project', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({ folderPath: folderPath, name: 'app', dependencies: { alpha: { path: 'alpha' } } });
    await writeSpecManifest({
      folderPath: join(folderPath, 'alpha'),
      name: 'alpha',
      dependencies: { beta: { path: '../beta' }, app: { path: '..' } },
    });
    await writeSpecManifest({
      folderPath: join(folderPath, 'beta'),
      name: 'beta',
      dependencies: { alpha: { path: '../alpha' } },
    });

    const outcome = await loadSpecProject(folderPath);

    expect(outcome.success && Object.keys(outcome.value).toSorted()).toEqual(['alpha', 'beta']);
  });

  it('answers manifest-not-found for a path dependency to a missing folder', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({ folderPath: folderPath, name: 'app', dependencies: { alpha: { path: 'missing' } } });

    const outcome = await loadSpecProject(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('manifest-not-found');
    expect(outcome.success === false && outcome.error.message).toContain(join(folderPath, 'missing'));
  });

  it('answers manifest-mismatch for a dependency key that differs from the name in its folder', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeSpecManifest({ folderPath: folderPath, name: 'app', dependencies: { alpha: { path: 'beta' } } });
    await writeSpecManifest({ folderPath: join(folderPath, 'beta'), name: 'beta', dependencies: {} });

    const outcome = await loadSpecProject(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('manifest-mismatch');
    expect(outcome.success === false && outcome.error.message).toContain('"alpha"');
    expect(outcome.success === false && outcome.error.message).toContain('"beta"');
  });

  it('answers resolution-conflict naming both folders that hold one name', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const firstFolderPath = join(folderPath, 'one', 'alpha');
    const secondFolderPath = join(folderPath, 'two', 'alpha');

    await writeSpecManifest({
      folderPath: folderPath,
      name: 'app',
      dependencies: { alpha: { path: 'one/alpha' }, beta: { path: 'beta' } },
    });
    await writeSpecManifest({ folderPath: firstFolderPath, name: 'alpha', dependencies: {} });
    await writeSpecManifest({ folderPath: secondFolderPath, name: 'alpha', dependencies: {} });
    await writeSpecManifest({
      folderPath: join(folderPath, 'beta'),
      name: 'beta',
      dependencies: { alpha: { path: '../two/alpha' } },
    });

    const outcome = await loadSpecProject(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('resolution-conflict');
    expect(outcome.success === false && outcome.error.message).toContain(firstFolderPath);
    expect(outcome.success === false && outcome.error.message).toContain(secondFolderPath);
  });
});

describe('saveManifest', () =>
{
  it('writes a manifest that loadManifest reads back the same', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const manifest = projectManifestSchema.parse({
      name: 'demo',
      version: '1.2.3',
      description: 'A demo.',
      license: 'Apache-2.0',
      repository: 'https://example.com/demo',
      keywords: ['demo'],
      minimumReleaseAgeHours: 0,
      dependencies: { zeta: '^1.0.0', alpha: { path: '../alpha' } },
    });

    expect(await saveManifest({ folderPath: folderPath, manifest: manifest })).toEqual({ success: true, value: null });
    expect(await loadManifest(folderPath)).toEqual({ success: true, value: manifest });
  });

  it('writes a minimal manifest with only its required fields', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const manifest = projectManifestSchema.parse({
      name: 'demo',
      version: '0.1.0',
      description: 'The package demo.',
      license: 'MIT',
    });

    await saveManifest({ folderPath: folderPath, manifest: manifest });

    expect(await readFile(join(folderPath, 'rattlebell.json'), 'utf8')).toBe(`{
  "name": "demo",
  "version": "0.1.0",
  "description": "The package demo.",
  "license": "MIT"
}
`);
  });

  it('writes the keys in the order of the schema and the dependencies sorted by name', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const manifest = projectManifestSchema.parse({
      dependencies: { zeta: '^1.0.0', beta: '^2.0.0', alpha: { path: '../alpha' } },
      keywords: ['demo'],
      license: 'MIT',
      description: 'The package demo.',
      version: '0.1.0',
      name: 'demo',
    });

    await saveManifest({ folderPath: folderPath, manifest: manifest });

    const document: unknown = JSON.parse(await readFile(join(folderPath, 'rattlebell.json'), 'utf8'));
    const keys = typeof document === 'object' && document !== null && Object.keys(document);
    const dependencies = typeof document === 'object' && document !== null && 'dependencies' in document
      && typeof document.dependencies === 'object' && document.dependencies !== null
      && Object.keys(document.dependencies);

    expect(keys).toEqual(['name', 'version', 'description', 'license', 'keywords', 'dependencies']);
    expect(dependencies).toEqual(['alpha', 'beta', 'zeta']);
  });

  it('writes the scripts before the dependencies, in the order of the author', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const manifest = projectManifestSchema.parse({
      name: 'demo',
      version: '0.1.0',
      description: 'The package demo.',
      license: 'MIT',
      dependencies: { json: '^1.0.0' },
      scripts: { release: 'bell check && bell publish', dev: 'bell run --bin serve' },
    });

    await saveManifest({ folderPath: folderPath, manifest: manifest });

    expect(await readFile(join(folderPath, 'rattlebell.json'), 'utf8')).toBe(`{
  "name": "demo",
  "version": "0.1.0",
  "description": "The package demo.",
  "license": "MIT",
  "scripts": {
    "release": "bell check && bell publish",
    "dev": "bell run --bin serve"
  },
  "dependencies": {
    "json": "^1.0.0"
  }
}
`);
  });

  it('writes the lists that waive the platform rule right after dependencies, each sorted by name', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const manifest = projectManifestSchema.parse({
      name: 'demo',
      version: '0.1.0',
      description: 'The package demo.',
      license: 'MIT',
      dependencies: { json: '^1.0.0' },
      unsafeDependencies: { zeta: '^1.0.0', alpha: '^2.0.0' },
      failedProofDependencies: { yaml: '0.3.0', csv: '1.0.0' },
      overrides: { json: '^1.2.0' },
    });

    await saveManifest({ folderPath: folderPath, manifest: manifest });

    expect(await readFile(join(folderPath, 'rattlebell.json'), 'utf8')).toBe(`{
  "name": "demo",
  "version": "0.1.0",
  "description": "The package demo.",
  "license": "MIT",
  "dependencies": {
    "json": "^1.0.0"
  },
  "unsafeDependencies": {
    "alpha": "^2.0.0",
    "zeta": "^1.0.0"
  },
  "failedProofDependencies": {
    "csv": "1.0.0",
    "yaml": "0.3.0"
  },
  "overrides": {
    "json": "^1.2.0"
  }
}
`);
    expect(await loadManifest(folderPath)).toEqual({ success: true, value: manifest });
  });
});

describe('createManifest', () =>
{
  const manifest = projectManifestSchema.parse({
    name: 'demo',
    version: '0.1.0',
    description: 'The package demo.',
    license: 'MIT',
    root: 'src/main.rt',
  });

  it('writes the manifest as saveManifest does', async () =>
  {
    const createdFolderPath = await createTemporaryFolder();
    const savedFolderPath = await createTemporaryFolder();

    await saveManifest({ folderPath: savedFolderPath, manifest: manifest });

    expect(getSpecValue(await createManifest({ folderPath: createdFolderPath, manifest: manifest }))).toBe('created');
    expect(await readFile(join(createdFolderPath, 'rattlebell.json'), 'utf8'))
      .toBe(await readFile(join(savedFolderPath, 'rattlebell.json'), 'utf8'));
  });

  it('leaves a rattlebell.json that stands there as it is', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'rattlebell.json'), 'by hand');

    expect(getSpecValue(await createManifest({ folderPath: folderPath, manifest: manifest }))).toBe('exists');
    expect(await readFile(join(folderPath, 'rattlebell.json'), 'utf8')).toBe('by hand');
  });
});
