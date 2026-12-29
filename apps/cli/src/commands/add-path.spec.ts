import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadLockfile } from '../lib/lockfile.ts';
import { loadManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildRecordingSpecContext } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { runSpecAdd } from '../testing/project-adds.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { addCommand } from './add.ts';

const createProject = async (lists: object = {}) =>
{
  const folder = await createTemporaryFolder();
  const project = join(folder, 'app');
  const library = join(folder, 'my library');
  const cwd = join(project, 'src');
  const fields = { version: '1.2.0', license: 'MIT', description: 'A project.' };
  const original = JSON.stringify({ ...fields, name: 'app', ...lists });

  await mkdir(cwd, { recursive: true });
  await mkdir(library);
  await writeFile(join(project, 'rattlebell.json'), original);
  await writeFile(join(library, 'rattlebell.json'), JSON.stringify({ ...fields, name: 'acme__strings' }));

  const spec = buildRecordingSpecContext({ cwd: cwd, answers: [] });
  const context = { ...spec.context, store: createPackageStore(join(folder, 'store')) };

  return { context: context, requests: spec.requestedUrls, project: project, library: library, original: original };
};

describe('bell add --path', () =>
{
  it('takes the name from that folder and records a path relative to the project from a nested call', async () =>
  {
    const { context, project, library, requests } = await createProject();
    const result = getSpecValue(await runSpecAdd({ context: context, positionals: [], path: '../../my library' }));

    expect(result.added).toEqual([{
      name: 'acme__strings',
      list: 'dependencies',
      path: '../my library',
      range: null,
      isUnsafe: false,
    }]);
    expect(drawSpecResult(addCommand, result).plain).toContain('Added @acme/strings');
    expect(drawSpecResult(addCommand, result).plain).toContain('../my library');
    expect(getSpecValue(await loadManifest(project)).dependencies).toEqual({
      acme__strings: { path: '../my library' },
    });
    expect(getSpecValue(await loadLockfile(project))?.packages).toEqual({
      acme__strings: { source: 'path', path: '../my library', dependencies: [] },
    });

    const repeated = getSpecValue(await runSpecAdd({ context: context, positionals: [], path: library }));

    expect(repeated.install.lockfileChanged).toBe(false);
    expect(requests).toEqual([]);
  });

  it.each([
    { dependencies: { acme__strings: '^1.0.0' } },
    { dependencies: { acme__strings: { path: '../other', version: '^1.0.0' } } },
    { unsafeDependencies: { acme__strings: '^1.0.0' } },
  ])('keeps a declared range for publishing in place of %j', async (lists) =>
  {
    const { context, project, library, requests } = await createProject(lists);
    const result = getSpecValue(await runSpecAdd({ context: context, positionals: [], path: library }));
    const manifest = getSpecValue(await loadManifest(project));

    expect(manifest.dependencies).toEqual({ acme__strings: { path: '../my library', version: '^1.0.0' } });
    expect(manifest.unsafeDependencies).toEqual({});
    expect(result.added[0]).toMatchObject({ name: 'acme__strings', path: '../my library', range: '^1.0.0' });
    expect(requests).toEqual([]);
  });

  it('uses the exact version from a failed proof waiver and removes the waiver', async () =>
  {
    const { context, project, library } = await createProject({ failedProofDependencies: { acme__strings: '1.2.0' } });

    getSpecValue(await runSpecAdd({ context: context, positionals: [], path: library }));
    const manifest = getSpecValue(await loadManifest(project));

    expect(manifest.failedProofDependencies).toEqual({});
    expect(manifest.dependencies).toEqual({ acme__strings: { path: '../my library', version: '1.2.0' } });
  });

  it('installs the local dependencies of the folder by their own relative paths', async () =>
  {
    const { context, library, project, requests } = await createProject();
    const nested = join(library, 'nested');
    const fields = { version: '1.0.0', license: 'MIT', description: 'A library.' };

    await mkdir(nested);
    await writeFile(join(nested, 'rattlebell.json'), JSON.stringify({ ...fields, name: 'text' }));
    await writeFile(
      join(library, 'rattlebell.json'),
      JSON.stringify({
        ...fields,
        name: 'acme__strings',
        dependencies: { text: { path: 'nested' } },
      }),
    );
    getSpecValue(await runSpecAdd({ context: context, positionals: [], path: library }));

    expect(getSpecValue(await loadLockfile(project))?.packages).toEqual({
      acme__strings: { source: 'path', path: '../my library', dependencies: ['text'] },
      text: { source: 'path', path: '../my library/nested', dependencies: [] },
    });
    expect(requests).toEqual([]);
  });

  it.each([
    { path: '../src', code: 'manifest-not-found' },
    { path: '..', code: 'resolution-conflict' },
    { path: '../../my library', code: 'version-unsatisfied' },
  ])('changes neither project file when $path gives $code', async ({ path, code }) =>
  {
    const { context, project, requests, original } = await createProject({ dependencies: { acme__strings: '^2.0.0' } });
    const error = getSpecError(await runSpecAdd({ context: context, positionals: [], path: path }));

    expect(error.code).toBe(code);
    expect(await readFile(join(project, 'rattlebell.json'), 'utf8')).toBe(original);
    expect((await readdir(project)).toSorted()).toEqual(['rattlebell.json', 'src']);
    expect(requests).toEqual([]);
  });

  it.each([
    { positionals: ['json'] },
    { isUnsafe: true },
    { allowsYoung: true },
    { allowsFailedProof: true },
    { path: '' },
  ])('refuses %j before looking up a folder or a package', async (other) =>
  {
    const spec = buildRecordingSpecContext({ cwd: await createTemporaryFolder(), answers: [] });
    const error = getSpecError(await runSpecAdd({ context: spec.context, positionals: [], path: 'missing', ...other }));

    expect(error.code).toBe('invalid-request');
    expect(error.fix).toContain('bell add --path');
    expect(spec.requestedUrls).toEqual([]);
  });
});
