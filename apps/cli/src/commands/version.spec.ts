import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { packageNameSchema } from '@rattlebell/contract/names';
import { VERSION_PART_MAX, versionSchema } from '@rattlebell/contract/versions';

import { buildRecordingSpecContext, countTerminalWrites } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { versionCommand } from './version.ts';

type SpecManifestFields = {
  name: string;
  version: string;
  description: string;
  license: string;
};

const specManifestFields: SpecManifestFields = {
  name: 'acme__file_path',
  version: '1.2.3',
  description: 'Paths of files.',
  license: 'MIT',
};

// The bytes saveManifest writes for these fields, so a spec sees that bell version changes nothing but the version.
const formatSpecManifestText = (fields: SpecManifestFields): string =>
{
  return `${JSON.stringify(fields, null, 2)}\n`;
};

const createSpecProject = async (
  fields: SpecManifestFields = specManifestFields,
): Promise<{ folderPath: string; manifestPath: string; }> =>
{
  const folderPath = await createTemporaryFolder();
  const manifestPath = join(folderPath, 'rattlebell.json');

  await writeFile(manifestPath, formatSpecManifestText(fields));

  return { folderPath: folderPath, manifestPath: manifestPath };
};

const runSpecVersion = async (params: {
  cwd: string;
  positionals: string[];
}): Promise<{ outcome: Awaited<ReturnType<typeof versionCommand.run>>; requestedUrls: string[]; }> =>
{
  const spec = buildRecordingSpecContext({ cwd: params.cwd, answers: [] });
  const outcome = await versionCommand.run({ options: {}, positionals: params.positionals }, spec.context);

  return { outcome: outcome, requestedUrls: spec.requestedUrls };
};

describe('bell version', () =>
{
  it.each([
    ['patch', '1.2.4'],
    ['minor', '1.3.0'],
    ['major', '2.0.0'],
    ['1.4.0', '1.4.0'],
    ['2.0.0-rc.1', '2.0.0-rc.1'],
  ])('raises 1.2.3 by %s to %s, changes only the version, and calls no route', async (argument, raised) =>
  {
    const project = await createSpecProject();

    const run = await runSpecVersion({ cwd: project.folderPath, positionals: [argument] });

    expect(run.outcome).toEqual({
      success: true,
      value: {
        manifestPath: project.manifestPath,
        name: 'acme__file_path',
        previousVersion: '1.2.3',
        version: raised,
      },
    });
    expect(await readFile(project.manifestPath, 'utf8')).toBe(
      formatSpecManifestText({ ...specManifestFields, version: raised }),
    );
    expect(run.requestedUrls).toEqual([]);
  });

  it('counts each of two raises that start together', async () =>
  {
    const project = await createSpecProject();
    const raise = () => runSpecVersion({ cwd: project.folderPath, positionals: ['patch'] });
    const runs = await Promise.all([raise(), raise()]);

    expect(runs.map((run) => run.outcome.success && run.outcome.value.version).toSorted()).toEqual(['1.2.4', '1.2.5']);
    expect(await readFile(project.manifestPath, 'utf8')).toBe(
      formatSpecManifestText({ ...specManifestFields, version: '1.2.5' }),
    );
  });

  it('raises the manifest of the nearest folder above the current one', async () =>
  {
    const project = await createSpecProject();
    const subfolderPath = join(project.folderPath, 'src', 'deep');

    await mkdir(subfolderPath, { recursive: true });

    const run = await runSpecVersion({ cwd: subfolderPath, positionals: ['minor'] });

    expect(run.outcome.success && run.outcome.value.manifestPath).toBe(project.manifestPath);
    expect(await readFile(project.manifestPath, 'utf8')).toBe(
      formatSpecManifestText({ ...specManifestFields, version: '1.3.0' }),
    );
  });

  it.each([
    [[], 'no argument'],
    [['patch', 'minor'], '2 arguments: patch minor'],
  ])('answers invalid-request for %j and leaves the manifest unchanged', async (positionals, received) =>
  {
    const project = await createSpecProject();

    const run = await runSpecVersion({ cwd: project.folderPath, positionals: positionals });

    expect(run.outcome.success === false && run.outcome.error.code).toBe('invalid-request');
    expect(run.outcome.success === false && run.outcome.error.message).toContain(received);
    expect(await readFile(project.manifestPath, 'utf8')).toBe(formatSpecManifestText(specManifestFields));
  });

  it.each(['v1.4.0', '1.4', '1.4.0+build.5', 'Patch', 'latest'])(
    'answers invalid-request for the argument %j and leaves the manifest unchanged',
    async (argument) =>
    {
      const project = await createSpecProject();

      const run = await runSpecVersion({ cwd: project.folderPath, positionals: [argument] });

      expect(run.outcome.success === false && run.outcome.error.code).toBe('invalid-request');
      expect(run.outcome.success === false && run.outcome.error.message).toContain(`"${argument}"`);
      expect(await readFile(project.manifestPath, 'utf8')).toBe(formatSpecManifestText(specManifestFields));
    },
  );

  it.each(['1.2.3', '1.2.2', '1.2.3-rc.1', '0.9.0'])(
    'answers invalid-request for %s, which is not greater than 1.2.3, and names the next patch',
    async (argument) =>
    {
      const project = await createSpecProject();

      const run = await runSpecVersion({ cwd: project.folderPath, positionals: [argument] });

      expect(run.outcome).toEqual({
        success: false,
        error: {
          code: 'invalid-request',
          message: `The version ${argument} is not greater than the version 1.2.3 in ${project.manifestPath}.`,
          fix:
            'A published version number is never used again, so the next version must come after 1.2.3. Run `bell version patch` to raise it to 1.2.4, or `bell version <version>` with a version greater than 1.2.3.',
        },
      });
      expect(await readFile(project.manifestPath, 'utf8')).toBe(formatSpecManifestText(specManifestFields));
    },
  );

  it('answers invalid-request for a level whose part would pass VERSION_PART_MAX and leaves the manifest unchanged', async () =>
  {
    const fields = { ...specManifestFields, version: `1.2.${VERSION_PART_MAX}` };
    const project = await createSpecProject(fields);

    const run = await runSpecVersion({ cwd: project.folderPath, positionals: ['patch'] });

    expect(run.outcome.success === false && run.outcome.error.code).toBe('invalid-request');
    expect(run.outcome.success === false && run.outcome.error.message).toBe(
      `The version 1.2.${VERSION_PART_MAX} in ${project.manifestPath} cannot be raised by patch: its patch part would pass ${VERSION_PART_MAX}, the largest number a part of a version holds.`,
    );
    expect(await readFile(project.manifestPath, 'utf8')).toBe(formatSpecManifestText(fields));
  });

  it('leaves out the patch hint of a version not greater when the patch part is at VERSION_PART_MAX', async () =>
  {
    const previousVersion = `1.2.${VERSION_PART_MAX}`;
    const project = await createSpecProject({ ...specManifestFields, version: previousVersion });

    const run = await runSpecVersion({ cwd: project.folderPath, positionals: [previousVersion] });

    expect(run.outcome.success === false && run.outcome.error.fix).toBe(
      `A published version number is never used again, so the next version must come after ${previousVersion}. Run \`bell version <version>\` with a version greater than ${previousVersion}.`,
    );
  });

  it('passes on manifest-not-found outside a project', async () =>
  {
    const folderPath = await createTemporaryFolder();

    const run = await runSpecVersion({ cwd: folderPath, positionals: ['patch'] });

    expect(run.outcome.success === false && run.outcome.error.code).toBe('manifest-not-found');
  });

  it('names the package with the old and the new version in both forms', () =>
  {
    const drawn = drawSpecResult(versionCommand, {
      manifestPath: '/project/rattlebell.json',
      name: packageNameSchema.parse(specManifestFields.name),
      previousVersion: versionSchema.parse('1.2.3'),
      version: versionSchema.parse('1.3.0'),
    });

    expect(drawn).toEqual({
      person: `
  ✓ Raised @acme/file_path   1.2.3 → 1.3.0

  Next   b publish
`,
      plain: `Raised @acme/file_path  1.2.3 → 1.3.0
`,
    });
  });

  it('writes nothing to the terminal', async () =>
  {
    const project = await createSpecProject();

    const writes = await countTerminalWrites(async () =>
    {
      await runSpecVersion({ cwd: project.folderPath, positionals: ['patch'] });
    });

    expect(writes).toBe(0);
  });
});
