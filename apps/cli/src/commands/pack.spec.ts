import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { packPackageFolder } from '@rattlebell/archive/pack';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandEvent } from '../command.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildRecordingSpecContext } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { SPEC_INTEGRITY } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { packCommand } from './pack.ts';

const TARBALL_FILE_NAME = 'acme__file_path-1.2.0.tgz';

const manifestFields = {
  name: 'acme__file_path',
  version: '1.2.0',
  description: 'Paths of files.',
  license: 'MIT',
};

const createProjectFolder = async (manifest: Record<string, unknown>): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await writeFolderFiles(folderPath, {
    'rattlebell.json': JSON.stringify(manifest),
    'src/lib.rt': 'lib',
  });

  return folderPath;
};

const runPack = async (params: {
  cwd: string;
  overwrite: boolean;
}): Promise<{
  outcome: Awaited<ReturnType<typeof packCommand.run>>;
  requestedUrls: string[];
  reportedEvents: CommandEvent[];
}> =>
{
  const spec = buildRecordingSpecContext({ cwd: params.cwd, answers: [] });
  const outcome = await packCommand.run({ options: { overwrite: params.overwrite }, positionals: [] }, spec.context);

  return { outcome: outcome, requestedUrls: spec.requestedUrls, reportedEvents: spec.reportedEvents };
};

describe('bell pack', () =>
{
  it('names files from build and dependency folders it packs, and a nested package it leaves out', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);

    await writeFolderFiles(folderPath, {
      '.gitignore': 'target/\nnode_modules/\nexample/\n',
      'example/rattlebell.json': JSON.stringify({ ...manifestFields, name: 'example' }),
      'example/src/lib.rt': 'lib',
      'node_modules/tool/README.md': 'instructions',
      'target/debug/generated.rs': 'code',
    });

    const run = await runPack({ cwd: folderPath, overwrite: false });
    const packed = getSpecValue(run.outcome);

    expect(packed.entryPaths).not.toContain('example/src/lib.rt');
    expect(packed.entryPaths).toContain('node_modules/tool/README.md');
    expect(packed.entryPaths).toContain('target/debug/generated.rs');
    expect(run.reportedEvents).toEqual([
      {
        kind: 'notice',
        text: expect.stringContaining('node_modules/tool/README.md, target/debug/generated.rs. The list') as string,
      },
      { kind: 'notice', text: expect.stringContaining('packed without "example"') as string },
    ]);
    expect(run.requestedUrls).toEqual([]);
  });

  it('reports only paths the archive carries and leaves ordinary source folders alone', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);

    await writeFolderFiles(folderPath, {
      'node_modules/tool/main.js': 'code',
      'target/debug/program': 'executable',
      'src/target/file.rt': 'source',
      'targets/info.md': 'notes',
      '.hidden/rattlebell.json': 'unread',
    });

    const run = await runPack({ cwd: folderPath, overwrite: false });

    expect(getSpecValue(run.outcome).entryPaths).toContain('src/target/file.rt');
    expect(run.reportedEvents).toEqual([]);
  });

  it('explains that a second root file travels in the archive and stays out of the build', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);

    await writeFile(join(folderPath, 'src', 'main.rt'), 'fn main() {}');

    const run = await runPack({ cwd: folderPath, overwrite: false });

    expect(getSpecValue(run.outcome).entryPaths).toContain('src/main.rt');
    expect(run.reportedEvents).toContainEqual({
      kind: 'notice',
      text:
        'The root in rattlebell.json is src/lib.rt. Builds and proofs skip src/main.rt. To use a different root, change the root field. For a separate program, use a path such as bins/serve/src/main.rt.',
    });
  });

  it('writes the bytes of the pack to <name>-<version>.tgz in the folder and sends no request', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);
    const expected = getSpecValue(await packPackageFolder(folderPath));

    const run = await runPack({ cwd: folderPath, overwrite: false });
    const filePath = join(folderPath, TARBALL_FILE_NAME);

    expect(run.outcome).toEqual({
      success: true,
      value: {
        name: 'acme__file_path',
        version: '1.2.0',
        fileName: TARBALL_FILE_NAME,
        filePath: filePath,
        sizeBytes: expected.bytes.length,
        integrity: expected.integrity,
        entryPaths: ['rattlebell.json', 'src/lib.rt'],
      },
    });
    expect(Buffer.from(await readFile(filePath)).equals(Buffer.from(expected.bytes))).toBe(true);
    expect(run.requestedUrls).toEqual([]);
  });

  it('counts the files for a person and lists them with --verbose and in the plain form', () =>
  {
    const result = {
      name: packageNameSchema.parse('acme__file_path'),
      version: versionSchema.parse('1.2.0'),
      fileName: TARBALL_FILE_NAME,
      filePath: `/project/${TARBALL_FILE_NAME}`,
      sizeBytes: 34_120,
      integrity: SPEC_INTEGRITY,
      entryPaths: ['rattlebell.json', 'src/lib.rt'],
    };
    const person = `
  ✓ Packed @acme/file_path 1.2.0
    ${TARBALL_FILE_NAME} · 34 kB · 2 files
    ${SPEC_INTEGRITY}
`;

    expect(drawSpecResult(packCommand, result)).toEqual({
      person: person,
      plain: `Packed @acme/file_path 1.2.0
  ${TARBALL_FILE_NAME} · 34 kB · 2 files
  ${SPEC_INTEGRITY}
  rattlebell.json
  src/lib.rt
`,
    });
    expect(drawSpecResult(packCommand, result, { isVerbose: true }).person).toBe(`${person}
    rattlebell.json
    src/lib.rt
`);
  });

  it('refuses tarball-exists on a second pack and leaves the file byte for byte', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);
    const filePath = join(folderPath, TARBALL_FILE_NAME);

    await runPack({ cwd: folderPath, overwrite: false });
    const firstBytes = await readFile(filePath);
    await writeFile(join(folderPath, 'src', 'lib.rt'), 'changed lib');

    const run = await runPack({ cwd: folderPath, overwrite: false });

    expect(run.outcome.success ? null : run.outcome.error.code).toBe('tarball-exists');
    expect((await readFile(filePath)).equals(firstBytes)).toBe(true);
    expect(run.requestedUrls).toEqual([]);
  });

  it('replaces the file with --overwrite and packs the same integrity as the first pack', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);
    const filePath = join(folderPath, TARBALL_FILE_NAME);

    const first = await runPack({ cwd: folderPath, overwrite: false });
    await writeFile(filePath, 'junk');

    const second = await runPack({ cwd: folderPath, overwrite: true });

    const firstPack = getSpecValue(first.outcome);

    expect(getSpecValue(second.outcome).integrity).toBe(firstPack.integrity);
    expect((await readFile(filePath)).length).toBe(firstPack.sizeBytes);
    expect(await readdir(folderPath)).toEqual(expect.not.arrayContaining([expect.stringMatching(/^\.bell-/u)]));
    expect(second.requestedUrls).toEqual([]);
  });

  it('refuses a file whose path holds an equals sign and writes no file', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);
    await writeFile(join(folderPath, 'src', 'a=b.rt'), 'lib');

    const run = await runPack({ cwd: folderPath, overwrite: false });
    const error = getSpecError(run.outcome);

    expect(error.code).toBe('archive-entry-refused');
    expect(error.message).toContain('"src/a=b.rt" is refused: the path holds an equals sign');
    expect((await readdir(folderPath)).toSorted()).toEqual(['rattlebell.json', 'src']);
  });

  it('refuses path-dependency-refused for a path dependency without a range and writes no file', async () =>
  {
    const folderPath = await createProjectFolder({
      ...manifestFields,
      dependencies: { acme__other: { path: 'other' } },
    });

    await mkdir(join(folderPath, 'other'));
    await writeFile(
      join(folderPath, 'other', 'rattlebell.json'),
      JSON.stringify({ ...manifestFields, name: 'acme__other' }),
    );

    const run = await runPack({ cwd: folderPath, overwrite: false });

    expect(run.outcome.success ? null : run.outcome.error.code).toBe('path-dependency-refused');
    expect((await readdir(folderPath)).toSorted()).toEqual(['other', 'rattlebell.json', 'src']);
    expect(run.requestedUrls).toEqual([]);
  });

  it('refuses a project with an entry in failedProofDependencies ahead of its path dependency and writes no file', async () =>
  {
    const folderPath = await createProjectFolder({
      ...manifestFields,
      dependencies: { acme__other: { path: 'other' } },
      failedProofDependencies: { ratgrep: '0.1.0', acme__glob: '2.0.0' },
    });

    const run = await runPack({ cwd: folderPath, overwrite: false });

    expect(run.outcome).toEqual({
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          'rattlebell.json lists ratgrep 0.1.0, @acme/glob 2.0.0 in failedProofDependencies. A project that builds with a package whose proof failed is not packed or published.',
        fix:
          'Replace ratgrep, @acme/glob with a version the platform accepted, added by `bell add` without a flag, or with another package, so that failedProofDependencies in rattlebell.json is empty, then run the command again.',
      },
    });
    expect((await readdir(folderPath)).toSorted()).toEqual(['rattlebell.json', 'src']);
  });

  it('tells that the package carries the unsafeDependencies of rattlebell.json as dependencies', async () =>
  {
    const folderPath = await createProjectFolder({
      ...manifestFields,
      unsafeDependencies: { acme__glob: '^2.0.0' },
    });

    const run = await runPack({ cwd: folderPath, overwrite: false });

    expect(run.outcome.success).toBe(true);
    expect(run.reportedEvents).toEqual([
      {
        kind: 'notice',
        text:
          'rattlebell.json lists @acme/glob in unsafeDependencies; the package carries them as dependencies, so a project that installs it needs a version the platform accepted or its own entry in unsafeDependencies.',
      },
    ]);
  });
});
