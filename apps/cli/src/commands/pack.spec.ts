import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { packPackageFolder } from '@rattlebell/archive/pack';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { unsupportedManifestForms } from '@rattlebell/contract/manifest.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandEvent } from '../command.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildRecordingSpecContext } from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createSpecCommit, runSpecGit, specGitEnvironment } from '../testing/git-repository.ts';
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
  outputDir?: string;
  verify?: string;
  env?: Record<string, string>;
}): Promise<{
  outcome: Awaited<ReturnType<typeof packCommand.run>>;
  requestedUrls: string[];
  reportedEvents: CommandEvent[];
}> =>
{
  const spec = buildRecordingSpecContext({ cwd: params.cwd, answers: [] });
  const outcome = await packCommand.run({
    options: { verify: params.verify ?? null, overwrite: params.overwrite, 'output-dir': params.outputDir ?? null },
    positionals: [],
  }, { ...spec.context, env: params.env ?? spec.context.env });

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

  it('names the packed files Git ignores, also in a subfolder of the repository, and none it tracks', async () =>
  {
    const repositoryPath = await createTemporaryFolder();
    const folderPath = join(repositoryPath, 'packages', 'path');

    runSpecGit(repositoryPath, ['init', '--quiet', '--template=']);
    await writeFolderFiles(folderPath, { 'docs/kept.md': 'kept', 'target/kept.rs': 'kept' });
    await createSpecCommit(repositoryPath, { 'packages/path/rattlebell.json': JSON.stringify(manifestFields) });
    await writeFolderFiles(repositoryPath, { '.gitignore': '*.md\n' });
    await writeFolderFiles(folderPath, {
      '.gitignore': 'target/\n',
      'src/lib.rt': 'lib',
      'a b.md': 'private',
      'c.md': 'private',
      'docs/ä.md': 'private',
      'target/debug/made.rs': 'made',
    });

    const run = await runPack({ cwd: folderPath, overwrite: false, env: specGitEnvironment });
    const { entryPaths } = getSpecValue(run.outcome);

    expect(entryPaths).toEqual(expect.arrayContaining(['a b.md', 'c.md', 'docs/kept.md']));
    // docs/kept.md and target/kept.rs are tracked, so the count holds docs/ä.md alone.
    expect(run.reportedEvents).toEqual([{
      kind: 'notice',
      text: expect.stringContaining(
        'The package includes target/debug/made.rs, a b.md, c.md, and 1 more file Git ignores. The list',
      ) as string,
    }]);
  });

  it('packs without a word where Git tracks every file or cannot answer', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);

    await writeFolderFiles(folderPath, { '.gitignore': '*.md\n', 'notes.md': 'notes' });
    expect((await runPack({ cwd: folderPath, overwrite: false, env: specGitEnvironment })).reportedEvents).toEqual([]);

    runSpecGit(folderPath, ['init', '--quiet', '--template=']);
    runSpecGit(folderPath, ['add', '--force', 'notes.md']);
    expect((await runPack({ cwd: folderPath, overwrite: true, env: specGitEnvironment })).reportedEvents).toEqual([]);

    runSpecGit(folderPath, ['rm', '--cached', '--quiet', 'notes.md']);
    expect((await runPack({ cwd: folderPath, overwrite: true, env: { PATH: folderPath } })).reportedEvents).toEqual([]);
    expect((await runPack({ cwd: folderPath, overwrite: true, env: specGitEnvironment })).reportedEvents).toEqual([
      { kind: 'notice', text: expect.stringContaining('The package includes notes.md. The list') as string },
    ]);
  });

  it('starts no program a repository names while it asks Git', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);

    runSpecGit(folderPath, ['init', '--quiet', '--template=']);
    await writeFolderFiles(folderPath, { '.gitignore': '*.md\n', 'notes.md': 'notes' });
    runSpecGit(folderPath, ['add', '.gitignore']);
    runSpecGit(folderPath, ['config', 'core.fsmonitor', 'touch started; false']);

    const run = await runPack({ cwd: folderPath, overwrite: false, env: specGitEnvironment });

    expect(run.reportedEvents).toHaveLength(1);
    expect(await readdir(folderPath)).not.toContain('started');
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

  it('creates a relative output folder below the caller and packs the same bytes as in the project', async () =>
  {
    const project = await createProjectFolder(manifestFields);
    const cwd = join(project, 'src');
    const folder = join('build files', 'packed');
    const expected = getSpecValue(await packPackageFolder(project));
    const run = await runPack({ cwd: cwd, overwrite: false, outputDir: folder });
    const result = getSpecValue(run.outcome);

    expect(result.fileName).toBe(TARBALL_FILE_NAME);
    expect(result.filePath).toBe(join(cwd, folder, TARBALL_FILE_NAME));
    expect(result.outputDirectory).toBe(join(cwd, folder));
    expect(result.integrity).toBe(expected.integrity);
    expect(await readFile(result.filePath)).toEqual(Buffer.from(expected.bytes));
    expect(await readdir(join(cwd, folder))).toEqual([TARBALL_FILE_NAME]);
    expect(await readdir(cwd)).not.toContain(TARBALL_FILE_NAME);
    expect(drawSpecResult(packCommand, result).plain).toContain(result.filePath);
    expect(run.requestedUrls).toEqual([]);
  });

  it('verifies a renamed tarball from a subfolder without writing or making a request', async () =>
  {
    const folder = await createProjectFolder(manifestFields);
    const cwd = join(folder, 'src');
    const packed = getSpecValue(await packPackageFolder(folder));
    const file = join(folder, 'for release.tgz');
    await writeFile(file, packed.bytes);

    const run = await runPack({ cwd: cwd, overwrite: false, verify: '../for release.tgz' });
    const result = getSpecValue(run.outcome);

    expect(result).toEqual({
      name: 'acme__file_path',
      version: '1.2.0',
      fileName: 'for release.tgz',
      filePath: file,
      sizeBytes: packed.bytes.length,
      integrity: packed.integrity,
      entryPaths: ['rattlebell.json', 'src/lib.rt'],
      verification: { matches: true, fileIntegrity: packed.integrity },
    });
    expect(packCommand.exitStatus?.(result)).toBe(0);
    expect(drawSpecResult(packCommand, result).plain).toContain('Verified @acme/file_path 1.2.0');
    expect(drawSpecResult(packCommand, result).plain).toContain(file);
    expect(await readdir(cwd)).toEqual(['lib.rt']);
    expect(await readFile(file)).toEqual(Buffer.from(packed.bytes));
    expect(run.requestedUrls).toEqual([]);
  });

  it('reports both integrities when a file of the same size differs', async () =>
  {
    const cwd = await createProjectFolder(manifestFields);
    const packed = getSpecValue(await packPackageFolder(cwd));
    const bytes = Buffer.from(packed.bytes);
    bytes.writeUInt8((bytes.readUInt8(0) + 1) % 256, 0);
    const file = join(cwd, TARBALL_FILE_NAME);
    await writeFile(file, bytes);

    const run = await runPack({ cwd: cwd, overwrite: false, verify: file });
    const result = getSpecValue(run.outcome);

    expect(result.verification).toEqual({ matches: false, fileIntegrity: computeIntegrity(bytes) });
    expect(result.integrity).toBe(packed.integrity);
    expect(packCommand.exitStatus?.(result)).toBe(2);
    const shown = drawSpecResult(packCommand, result).plain;
    expect(shown).toContain('differs from @acme/file_path 1.2.0');
    expect(shown).toContain(file);
    expect(shown).toContain(computeIntegrity(bytes));
    expect(shown).toContain(packed.integrity);
    expect(await readFile(file)).toEqual(bytes);
    expect(run.requestedUrls).toEqual([]);
  });

  it('keeps ok true on a difference under --json and reports an error for an unreadable comparison', async () =>
  {
    const cwd = await createProjectFolder(manifestFields);
    const spec = buildRecordingSpecContext({ cwd: cwd, answers: [] });
    const first = getSpecValue((await runPack({ cwd: cwd, overwrite: false })).outcome);
    const args = ['pack', '--verify', first.fileName, '--json'];

    await writeFile(join(cwd, 'src/lib.rt'), 'changed');
    const changed = await runSpecBellInContext(spec.context, args);

    expect(changed.exitStatus).toBe(2);
    expect(parseJsonText(changed.stdout)).toMatchObject({
      ok: true,
      result: { filePath: first.filePath, verification: { matches: false, fileIntegrity: first.integrity } },
    });

    const missing = await runSpecBellInContext(spec.context, ['pack', '--verify=missing.tgz', '--json']);

    expect(missing.exitStatus).toBe(1);
    expect(parseJsonText(missing.stdout)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    expect(spec.requestedUrls).toEqual([]);
  });

  it('compares with what would be published now, leaving a previous pack alone', async () =>
  {
    const cwd = await createProjectFolder(manifestFields);
    const first = getSpecValue((await runPack({ cwd: cwd, overwrite: false })).outcome);
    const original = await readFile(first.filePath);

    await writeFile(join(cwd, 'src/lib.rt'), 'a change');
    const run = await runPack({ cwd: cwd, overwrite: false, verify: first.filePath });
    const result = getSpecValue(run.outcome);

    expect(result.verification).toEqual({ matches: false, fileIntegrity: first.integrity });
    expect(result.integrity).not.toBe(first.integrity);
    expect(await readFile(first.filePath)).toEqual(original);
    expect(run.requestedUrls).toEqual([]);
  });

  it.each([
    { title: 'replacement', options: { overwrite: true, verify: 'earlier.tgz' } },
    { title: 'an output folder', options: { overwrite: false, verify: 'earlier.tgz', outputDir: 'dist' } },
    { title: 'an empty file name', options: { overwrite: false, verify: '' } },
  ])('refuses $title before reading a project with --verify', async ({ options }) =>
  {
    const cwd = await createTemporaryFolder();
    const run = await runPack({ cwd: cwd, ...options });

    expect(getSpecError(run.outcome)).toMatchObject({ code: 'invalid-request' });
    expect(await readdir(cwd)).toEqual([]);
    expect(run.requestedUrls).toEqual([]);
  });

  it('requires an existing file and never creates the requested path', async () =>
  {
    const cwd = await createProjectFolder(manifestFields);

    for (const verification of ['src', 'missing/out.tgz'])
    {
      const run = await runPack({ cwd: cwd, overwrite: false, verify: verification });

      expect(getSpecError(run.outcome).message).toContain(join(cwd, verification));
      expect(run.requestedUrls).toEqual([]);
    }
    expect((await readdir(cwd)).toSorted()).toEqual(['rattlebell.json', 'src']);
  });

  it('applies --overwrite only to the requested folder and leaves the other tarball alone', async () =>
  {
    const cwd = await createProjectFolder(manifestFields);
    const outputDir = await createTemporaryFolder();
    const oldFile = join(cwd, TARBALL_FILE_NAME);
    const file = join(outputDir, TARBALL_FILE_NAME);

    await writeFile(oldFile, 'local');
    await writeFile(file, 'kept');

    const refused = await runPack({ cwd: cwd, overwrite: false, outputDir: outputDir });
    const error = getSpecError(refused.outcome);

    expect(error.code).toBe('tarball-exists');
    expect(error.message).toContain(file);
    expect(error.fix).toContain('--overwrite');
    expect(error.fix).not.toContain('`bell pack --overwrite`');
    expect(await readFile(file, 'utf8')).toBe('kept');

    const replaced = getSpecValue((await runPack({ cwd: cwd, overwrite: true, outputDir: outputDir })).outcome);

    expect((await readFile(file)).length).toBe(replaced.sizeBytes);
    expect(await readFile(oldFile, 'utf8')).toBe('local');
  });

  it('refuses a file as an output folder and keeps it even with --overwrite', async () =>
  {
    const cwd = await createProjectFolder(manifestFields);
    const file = join(cwd, 'target');

    await writeFile(file, 'keep');

    const run = await runPack({ cwd: cwd, overwrite: true, outputDir: file });

    expect(getSpecError(run.outcome).code).toBe('file-system-failed');
    expect(await readFile(file, 'utf8')).toBe('keep');
    expect(await readdir(cwd)).not.toContain(TARBALL_FILE_NAME);
  });

  it('leaves no folder after a refusal and rejects an empty folder name before packing', async () =>
  {
    const cwd = await createProjectFolder(manifestFields);

    await writeFile(join(cwd, 'src', 'a=b.rt'), 'lib');

    const refused = await runPack({ cwd: cwd, overwrite: false, outputDir: 'artifacts' });
    const empty = await runPack({ cwd: cwd, overwrite: false, outputDir: '' });

    expect(getSpecError(refused.outcome).code).toBe('archive-entry-refused');
    expect(getSpecError(empty.outcome).code).toBe('invalid-request');
    expect(await readdir(cwd)).not.toContain('artifacts');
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

  it.each(unsupportedManifestForms)('refuses $keyText as not supported yet and writes no file', async (testCase) =>
  {
    const folderPath = await createProjectFolder({ ...manifestFields, ...testCase.fields });
    const run = await runPack({ cwd: folderPath, overwrite: false });
    const error = getSpecError(run.outcome);

    expect(error.code).toBe('invalid-manifest');
    expect(error.message).toContain(`${testCase.keyText}, which this version of bell does not support yet`);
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

  it.each([
    {
      title: 'an internal crate without a root file',
      files: { 'crates/codec/src/parse.rt': 'lib' },
      message:
        'the folder "crates/codec" holds no regular file at src/lib.rt or src/lib.rs, so it is no internal crate',
    },
    {
      title: 'a program without a root file',
      files: { 'bins/serve/src/lib.rt': 'lib' },
      message: 'the folder "bins/serve" holds no regular file at src/main.rt or src/main.rs, so it is no program',
    },
    {
      title: 'internal crates that use each other in a circle',
      files: {
        'crates/codec/src/lib.rt': 'use acme__file_path___text::trim;\n',
        'crates/text/src/lib.rt': 'use acme__file_path___codec::parse;\n',
      },
      message: 'the internal crates use each other in a circle: ',
    },
    {
      title: 'an internal crate whose name has over 64 characters',
      files: { [`crates/${'a'.repeat(50)}/src/lib.rt`]: 'lib' },
      message: `names the crate acme__file_path___${
        'a'.repeat(50)
      }, which has 68 characters, and at most 64 are allowed`,
    },
    {
      title: '33 internal crates',
      files: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`crates/part${i}/src/lib.rt`, 'lib'])),
      message: 'the package has 33 internal crates, and at most 32 are allowed',
    },
    {
      title: 'a root file inside a nested package',
      files: { 'src/rattlebell.json': '{}' },
      message:
        'the package would lack "src/lib.rt", the root file of the package, since the folder "src" holds a rattlebell.json of its own',
    },
    {
      title: 'the root file of an internal crate inside a nested package',
      files: { 'crates/codec/src/lib.rt': 'lib', 'crates/codec/src/rattlebell.json': '{}' },
      message:
        'the package would lack "crates/codec/src/lib.rt", the root file of the internal crate acme__file_path___codec',
    },
  ])('refuses $title with invalid-package-folder and writes no file', async ({ files, message }) =>
  {
    const folderPath = await createProjectFolder(manifestFields);

    await writeFolderFiles(folderPath, files);

    const namesBefore = await readdir(folderPath);
    const run = await runPack({ cwd: folderPath, overwrite: false });
    const error = getSpecError(run.outcome);

    expect(error.code).toBe('invalid-package-folder');
    expect(error.message).toContain(message);
    expect(await readdir(folderPath)).toEqual(namesBefore);
    expect(run.reportedEvents).toEqual([]);
  });

  it('packs the files of an internal crate, also one with a tests/ folder', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);
    const crateFiles = {
      'crates/codec/specs/codec.antt': 'theorem',
      'crates/codec/src/lib.rt': 'lib',
      'crates/codec/tests/round.rt': 'test',
    };

    await writeFolderFiles(folderPath, crateFiles);

    const run = await runPack({ cwd: folderPath, overwrite: false });

    expect(getSpecValue(run.outcome).entryPaths).toEqual([
      ...Object.keys(crateFiles),
      'rattlebell.json',
      'src/lib.rt',
    ]);
    expect(run.reportedEvents).toEqual([]);
  });

  it('leaves a nested package in crates/ and in bins/ out with a notice and refuses nothing', async () =>
  {
    const folderPath = await createProjectFolder(manifestFields);

    await writeFolderFiles(folderPath, {
      'bins/serve/rattlebell.json': '{}',
      'crates/codec/rattlebell.json': '{}',
    });

    const run = await runPack({ cwd: folderPath, overwrite: false });

    expect(getSpecValue(run.outcome).entryPaths).toEqual(['rattlebell.json', 'src/lib.rt']);
    expect(run.reportedEvents).toEqual([
      {
        kind: 'notice',
        text:
          'The package is packed without "bins/serve", "crates/codec", since a folder with a rattlebell.json of its own is another package, which is published from there.',
      },
    ]);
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
