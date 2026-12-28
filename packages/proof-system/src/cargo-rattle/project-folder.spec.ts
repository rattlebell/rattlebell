import type { ProofProject } from '../proof-system.ts';
import type { ToolFolders } from './project-folder.ts';

import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { getToolFolders, loadProofRecordText, loadSourceTexts, writeToolProject } from './project-folder.ts';
import { greetingPackage, shoutPackage, writeSampleProject } from './sample-packages.fixtures.ts';
import { buildProofToolProject, buildToolProject } from './tool-project.ts';

const listFilePaths = async (folderPath: string): Promise<string[]> =>
{
  const entries = await readdir(folderPath, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(folderPath.length + 1))
    .toSorted();
};

type SpecProject = {
  project: ProofProject;
  packagesFolderPath: string;
  folders: ToolFolders;
};

const createSpecProject = async (): Promise<SpecProject> =>
{
  const folderPath = await createTemporaryFolder();
  const packagesFolderPath = join(folderPath, 'packages');

  return {
    project: await writeSampleProject(packagesFolderPath, [greetingPackage, shoutPackage]),
    packagesFolderPath: packagesFolderPath,
    folders: getToolFolders(join(folderPath, 'work')),
  };
};

describe('writeToolProject', () =>
{
  it('writes the manifest, the program above the root, and the sources of each crate alone', async () =>
  {
    const { project, packagesFolderPath, folders } = await createSpecProject();

    await writeFile(join(packagesFolderPath, 'acme__shout', 'rattlebell.json'), '{}');
    await writeFile(join(packagesFolderPath, 'acme__shout', 'src', 'main.rt'), 'fn main() {}\n');
    await mkdir(join(packagesFolderPath, 'acme__shout', 'target'));
    await writeFile(join(packagesFolderPath, 'acme__shout', 'target', 'lib.rt'), '');

    const written = await writeToolProject(buildProofToolProject(project), folders);

    expect(written).toEqual({ success: true, value: { rootlessCrateNames: [] } });
    expect(await listFilePaths(folders.projectFolderPath)).toEqual([
      'Rattle.json',
      'acme__greeting/proofs/Lib.antt',
      'acme__greeting/src/lib.rt',
      'acme__shout/proofs/Lib.antt',
      'acme__shout/src/lib.rt',
      'proof_root/src/main.rt',
    ]);
    expect(await readFile(join(folders.projectFolderPath, 'acme__shout', 'src', 'lib.rt'), 'utf8')).toBe(
      shoutPackage.files['src/lib.rt'],
    );
  });

  it('follows no link of a package, neither to a file nor to a folder', async () =>
  {
    const { project, packagesFolderPath, folders } = await createSpecProject();
    const secretFolderPath = await createTemporaryFolder();

    await writeFile(join(secretFolderPath, 'secret.rt'), 'the secret');
    await writeFile(join(secretFolderPath, 'Secret.antt'), 'the secret');
    await symlink(join(secretFolderPath, 'secret.rt'), join(packagesFolderPath, 'acme__shout', 'src', 'secret.rt'));
    await symlink(secretFolderPath, join(packagesFolderPath, 'acme__shout', 'src', 'secrets'));
    await symlink(secretFolderPath, join(packagesFolderPath, 'acme__shout', 'specs'));

    await writeToolProject(buildToolProject(project), folders);

    expect(await listFilePaths(join(folders.projectFolderPath, 'acme__shout'))).toEqual([
      'proofs/Lib.antt',
      'src/lib.rt',
    ]);
  });

  it('copies a nested file at its path within the package, with forward slashes', async () =>
  {
    const { project, packagesFolderPath, folders } = await createSpecProject();
    const shoutFolderPath = join(packagesFolderPath, 'acme__shout');

    await mkdir(join(shoutFolderPath, 'src', 'texts', 'loud'), { recursive: true });
    await writeFile(join(shoutFolderPath, 'src', 'texts', 'loud', 'shout.txt'), 'HELLO');
    await mkdir(join(shoutFolderPath, 'proofs', 'volume'));
    await writeFile(join(shoutFolderPath, 'proofs', 'volume', 'Loud.antt'), '');
    await writeFile(join(shoutFolderPath, 'proofs', 'volume', 'notes.txt'), '');

    await writeToolProject(buildToolProject(project), folders);

    const crateFolderPath = join(folders.projectFolderPath, 'acme__shout');

    expect(await listFilePaths(crateFolderPath)).toEqual([
      'proofs/Lib.antt',
      'proofs/volume/Loud.antt',
      'src/lib.rt',
      'src/texts/loud/shout.txt',
    ]);
    expect(await readFile(join(crateFolderPath, 'src/texts/loud/shout.txt'), 'utf8')).toBe('HELLO');
  });

  it('copies a file with a dot name the code can include, and nothing below a folder with one', async () =>
  {
    const { project, packagesFolderPath, folders } = await createSpecProject();
    const codeFolderPath = join(packagesFolderPath, 'acme__shout', 'src');
    const nestedFolderPath = join(codeFolderPath, 'app', '.rattlebell', 'rattle', 'square', 'src');

    await writeFile(join(codeFolderPath, '.banner'), 'HELLO');
    await mkdir(nestedFolderPath, { recursive: true });
    await writeFile(join(nestedFolderPath, 'lib.rt'), '');

    await writeToolProject(buildToolProject(project), folders);

    expect(await listFilePaths(join(folders.projectFolderPath, 'acme__shout'))).toEqual([
      'proofs/Lib.antt',
      'src/.banner',
      'src/lib.rt',
    ]);
  });

  it('removes what an earlier run wrote but the caches of the tool', async () =>
  {
    const { project, folders } = await createSpecProject();

    await mkdir(join(folders.projectFolderPath, 'acme__old', 'src'), { recursive: true });
    await writeFile(join(folders.projectFolderPath, 'acme__old', 'src', 'lib.rt'), '');
    await mkdir(join(folders.targetFolderPath, 'prove'), { recursive: true });
    await writeFile(join(folders.targetFolderPath, 'prove', 'record.json'), '{}');
    await writeFile(join(folders.targetFolderPath, 'prove', 'cache'), '');

    await writeToolProject(buildToolProject(project), folders);

    expect(await readdir(folders.projectFolderPath)).not.toContain('acme__old');
    expect(await listFilePaths(folders.targetFolderPath)).toEqual(['prove/cache']);
    expect(await loadProofRecordText(folders)).toEqual({ success: true, value: null });
  });

  it('copies a file a proof stops on for every other command, also over the project of a proof', async () =>
  {
    const { project, packagesFolderPath, folders } = await createSpecProject();
    const copiedFilePath = join(folders.projectFolderPath, 'acme__shout', 'src', 'BUILD');

    await writeFile(join(packagesFolderPath, 'acme__shout', 'src', 'BUILD'), 'a text');

    await writeToolProject(buildProofToolProject(project), folders);

    expect(await listFilePaths(folders.projectFolderPath)).not.toContain('acme__shout/src/BUILD');

    await writeToolProject(buildToolProject(project), folders);

    expect(await readFile(copiedFilePath, 'utf8')).toBe('a text');
    expect(await readdir(folders.projectFolderPath)).not.toContain('proof_root');
  });

  it('fails where the work folder cannot be written', async () =>
  {
    const { project } = await createSpecProject();
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'work'), 'a file, not a folder');

    const written = await writeToolProject(buildToolProject(project), getToolFolders(join(folderPath, 'work')));

    expect(written).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
    expect(written.success ? null : written.error.message).toContain('could not prepare the project');
  });
});

describe('loadSourceTexts', () =>
{
  it('reads each file out of the project the tool read, by the path the tool names it by', async () =>
  {
    const { project, folders } = await createSpecProject();

    await writeToolProject(buildToolProject(project), folders);

    expect(await loadSourceTexts(folders, ['acme__shout/src/lib.rt'])).toEqual({
      success: true,
      value: new Map([['acme__shout/src/lib.rt', shoutPackage.files['src/lib.rt']]]),
    });
  });

  it('says that a file cannot be read, with its path and the system code', async () =>
  {
    const folders = getToolFolders(await createTemporaryFolder());
    const filePath = join(folders.projectFolderPath, 'acme__shout', 'src', 'lib.rt');

    expect(await loadSourceTexts(folders, ['acme__shout/src/lib.rt'])).toMatchObject({
      success: false,
      error: {
        code: 'file-system-failed',
        message: `rattlebell could not read the source file ${filePath}: the file system answered ENOENT.`,
      },
    });
  });
});

describe('loadProofRecordText', () =>
{
  it('says that the record cannot be read, with its path and the system code', async () =>
  {
    const folders = getToolFolders(await createTemporaryFolder());
    const recordPath = join(folders.targetFolderPath, 'prove', 'record.json');

    await mkdir(recordPath, { recursive: true });

    expect(await loadProofRecordText(folders)).toMatchObject({
      success: false,
      error: {
        code: 'file-system-failed',
        message: `rattlebell could not read the record of the proof ${recordPath}: the file system answered EISDIR.`,
      },
    });
  });
});
