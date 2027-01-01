import type { BuiltCrate, ProofCrate, ProofProject } from '../proof-system.ts';
import type { TakeOrders } from './built-crates.ts';
import type { SamplePackage } from './sample-packages.fixtures.ts';
import type { ToolFolders } from './tool-places.ts';
import type { ToolProject } from './tool-project.ts';

import { chmod, mkdir, readdir, readFile, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { listFolderFilePaths } from '@rattlebell/archive/archive.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { loadPackageTestFiles } from '../package/tests.ts';
import { getRootCrate } from '../proof-project.ts';
import { buildTakeOrders, listBuiltFileNames } from './built-crates.ts';
import { loadSourceTexts, loadToolText, writeBuiltCrates, writeToolProject } from './project-folder.ts';
import {
  addFiles,
  addInternalCrates,
  addPrograms,
  appPackage,
  greetingPackage,
  greetingWithTestsPackage,
  shoutPackage,
  shoutWithProgramsPackage,
  shoutWithTestsPackage,
  writeSampleProject,
} from './sample-packages.fixtures.ts';
import { buildSpecBuiltCrate, createSpecBuiltCrate, getSpecBuiltFileText } from './spec-project.fixtures.ts';
import { getToolFolders, toolPathSchema } from './tool-places.ts';
import { buildProofToolProject, buildTestToolProject, buildToolProject } from './tool-project.ts';

type WriteParams = Parameters<typeof writeToolProject>[0];

type SpecProject = {
  project: ProofProject;
  packagesFolderPath: string;
  folders: ToolFolders;
};

// An internal crate that nothing uses.
const unusedCrateTexts = { codec: 'pub fn size() -> u8 {\n    1\n}\n' };

const createSpecProject = async (): Promise<SpecProject> =>
{
  const folderPath = await createTemporaryFolder();
  const packagesFolderPath = join(folderPath, 'packages');

  return {
    project: await writeSampleProject(packagesFolderPath, [greetingPackage, shoutPackage]),
    packagesFolderPath: packagesFolderPath,
    folders: getToolFolders(join(folderPath, 'work'), join),
  };
};

const specBasis: WriteParams['basis'] = {
  compilerIntegrity: buildSpecIntegrity('s'),
  proofSystem: { name: 'cargo-rattle', methodVersion: 2 },
};

const writeSpecProject = (toolProject: ToolProject, folders: ToolFolders): ReturnType<typeof writeToolProject> =>
{
  return writeToolProject({ toolProject: toolProject, folders: folders, basis: specBasis });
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

    const written = await writeSpecProject(buildProofToolProject(project), folders);

    expect(written).toMatchObject({ success: true, value: { rootlessPackageNames: [] } });
    expect(await listFolderFilePaths(folders.projectFolderPath)).toEqual([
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

    await writeSpecProject(buildToolProject(project), folders);

    expect(await listFolderFilePaths(join(folders.projectFolderPath, 'acme__shout'))).toEqual([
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

    await writeSpecProject(buildToolProject(project), folders);

    const crateFolderPath = join(folders.projectFolderPath, 'acme__shout');

    expect(await listFolderFilePaths(crateFolderPath)).toEqual([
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

    await writeSpecProject(buildToolProject(project), folders);

    expect(await listFolderFilePaths(join(folders.projectFolderPath, 'acme__shout'))).toEqual([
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
    await mkdir(join(folders.builtCratesFolderPath, 'acme__old'), { recursive: true });
    await writeFile(join(folders.builtCratesFolderPath, 'acme__old', 'acme__old.rti'), '');

    await writeSpecProject(buildToolProject(project), folders);

    expect(await readdir(folders.workFolderPath)).not.toContain('built');
    expect(await readdir(folders.projectFolderPath)).not.toContain('acme__old');
    expect(await listFolderFilePaths(folders.targetFolderPath)).toEqual(['prove/cache']);
  });

  it('copies a file a proof stops on for every other command, also over the project of a proof', async () =>
  {
    const { project, packagesFolderPath, folders } = await createSpecProject();
    const copiedFilePath = join(folders.projectFolderPath, 'acme__shout', 'src', 'BUILD');

    await writeFile(join(packagesFolderPath, 'acme__shout', 'src', 'BUILD'), 'a text');

    await writeSpecProject(buildProofToolProject(project), folders);

    expect(await listFolderFilePaths(folders.projectFolderPath)).not.toContain('acme__shout/src/BUILD');

    await writeSpecProject(buildToolProject(project), folders);

    expect(await readFile(copiedFilePath, 'utf8')).toBe('a text');
    expect(await readdir(folders.projectFolderPath)).not.toContain('proof_root');
  });

  it('fails where the work folder cannot be written', async () =>
  {
    const { project } = await createSpecProject();
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'work'), 'a file, not a folder');

    const written = await writeSpecProject(buildToolProject(project), getToolFolders(join(folderPath, 'work'), join));

    expect(written).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
    expect(written.success ? null : written.error.message).toContain('could not prepare the project');
  });

  it('writes the root in the folder of the project for a run of tests, with its tests/ and no test of a dependency', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const project = await writeSampleProject(join(folderPath, 'packages'), [
      greetingWithTestsPackage,
      {
        ...shoutWithTestsPackage,
        files: {
          ...shoutWithTestsPackage.files,
          'tests/deep/.notes.txt': 'a text',
          'tests/.drafts/a.rt': 'a draft\n',
          'src/BUILD': 'a text',
        },
      },
    ]);
    const folders = getToolFolders(join(folderPath, 'work'), join);

    await writeSpecProject(buildTestToolProject(project, { found: [], faults: [] }), folders);

    expect(await listFolderFilePaths(folders.projectFolderPath)).toEqual([
      'Rattle.json',
      'bins/2048/proofs/Lib.antt',
      'bins/2048/src/main.rt',
      'dependencies/acme__greeting/Rattle.json',
      'dependencies/acme__greeting/proofs/Lib.antt',
      'dependencies/acme__greeting/src/lib.rt',
      'proofs/Lib.antt',
      'src/BUILD',
      'src/lib.rt',
      'tests/From-Outside.rt',
      'tests/deep/.notes.txt',
      'tests/volumes.rt',
    ]);
  });

  it('copies each internal crate from its folder in its package, and leaves out one of a dependency no crate reaches', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const project = await writeSampleProject(join(folderPath, 'packages'), [
      addInternalCrates(greetingPackage, unusedCrateTexts),
      addInternalCrates(shoutPackage, unusedCrateTexts),
    ]);
    const folders = getToolFolders(join(folderPath, 'work'), join);

    expect(await writeSpecProject(buildToolProject(project), folders)).toMatchObject({
      success: true,
      value: { rootlessPackageNames: [] },
    });
    expect(await listFolderFilePaths(folders.projectFolderPath)).toEqual([
      'Rattle.json',
      'acme__greeting/proofs/Lib.antt',
      'acme__greeting/src/lib.rt',
      'acme__shout/proofs/Lib.antt',
      'acme__shout/src/lib.rt',
      'acme__shout___codec/proofs/Lib.antt',
      'acme__shout___codec/src/lib.rt',
    ]);

    await writeSpecProject(buildTestToolProject(project, { found: [], faults: [] }), folders);

    expect(await listFolderFilePaths(folders.projectFolderPath)).toEqual([
      'Rattle.json',
      'crates/codec/proofs/Lib.antt',
      'crates/codec/src/lib.rt',
      'dependencies/acme__greeting/Rattle.json',
      'dependencies/acme__greeting/proofs/Lib.antt',
      'dependencies/acme__greeting/src/lib.rt',
      'proofs/Lib.antt',
      'src/lib.rt',
    ]);
  });

  it('follows no link below tests/, which the test files name as a fault', async () =>
  {
    const { project, packagesFolderPath, folders } = await createSpecProject();
    const shoutFolderPath = join(packagesFolderPath, 'acme__shout');
    const secretFolderPath = await createTemporaryFolder();

    await writeFile(join(secretFolderPath, 'secret.rt'), 'the secret');
    await mkdir(join(shoutFolderPath, 'tests', 'deep'), { recursive: true });
    await writeFile(join(shoutFolderPath, 'tests', 'deep', 'notes.txt'), 'a text');
    await symlink(secretFolderPath, join(shoutFolderPath, 'tests', 'deep', 'secrets'));

    const testFiles = await loadPackageTestFiles(shoutFolderPath);

    await writeSpecProject(buildTestToolProject(project, testFiles), folders);

    expect(testFiles.faults).toEqual(['"tests/deep/secrets" is a link, and no test run follows one']);
    expect(await listFolderFilePaths(join(folders.projectFolderPath, 'tests'))).toEqual(['deep/notes.txt']);
  });

  it('writes no tests/ for a package without one, and follows no link to one', async () =>
  {
    const { project, packagesFolderPath, folders } = await createSpecProject();
    const toolProject = buildTestToolProject(project, { found: [], faults: [] });
    const secretFolderPath = await createTemporaryFolder();

    expect(await writeSpecProject(toolProject, folders)).toMatchObject({ success: true });

    await writeFile(join(secretFolderPath, 'secret.rt'), 'the secret');
    await symlink(secretFolderPath, join(packagesFolderPath, 'acme__shout', 'tests'));

    expect(await writeSpecProject(toolProject, folders)).toMatchObject({ success: true });
    expect(await readdir(folders.projectFolderPath)).not.toContain('tests');
  });
});

describe('writeToolProject, for the digest of what a proof reads', () =>
{
  type BuildSpecLayout = (project: ProofProject) => ToolProject;

  const buildTestLayout: BuildSpecLayout = (project) => buildTestToolProject(project, { found: [], faults: [] });

  // Of the packages in a new folder, so no digest rests on where they stand.
  const computeSpecDigest = async (params: {
    packages: SamplePackage[];
    changeProject?: (project: ProofProject) => ProofProject;
    buildLayout?: BuildSpecLayout;
    basis?: Partial<WriteParams['basis']>;
  }): Promise<string> =>
  {
    const folderPath = await createTemporaryFolder();
    const project = await writeSampleProject(join(folderPath, 'packages'), params.packages);
    const written = await writeToolProject({
      toolProject: (params.buildLayout ?? buildProofToolProject)(params.changeProject?.(project) ?? project),
      folders: getToolFolders(join(folderPath, 'work'), join),
      basis: { ...specBasis, ...params.basis },
    });

    if (!written.success)
    {
      throw new Error(`The project could not be written: ${written.error.message}`);
    }

    return written.value.proofInputDigest;
  };

  const buildFaultyProject = (project: ProofProject): ProofProject =>
  {
    return { ...project, programs: { ...project.programs, faults: ['bins/a is no program'] } };
  };

  const changeRoot = (change: Partial<ProofCrate>): (project: ProofProject) => ProofProject =>
  {
    return (project) =>
    {
      return { ...project, crates: [...project.crates.slice(0, -1), { ...getRootCrate(project), ...change }] };
    };
  };

  const specPackages = [greetingPackage, shoutPackage];

  // A released bell compares the digest with one it stored, so a change of the value retires every stored one.
  it('answers the value it always had for one project', async () =>
  {
    const packages = [greetingPackage, addInternalCrates(shoutWithProgramsPackage, unusedCrateTexts)];

    expect(await computeSpecDigest({ packages: packages })).toBe('sha256-v8r6Ol9vTT1EAWqgkEk5OEgwSfv26+3axazr1a41cqE=');
  });

  it.each([
    { title: 'a library, which a proof puts a program above', packages: specPackages },
    { title: 'a library with programs', packages: [greetingPackage, shoutWithProgramsPackage] },
    { title: 'a program', packages: [greetingPackage, shoutPackage, appPackage] },
    { title: 'a package with tests', packages: [greetingWithTestsPackage, shoutWithTestsPackage] },
    {
      title: 'a library with an internal crate',
      packages: [greetingPackage, addInternalCrates(shoutPackage, unusedCrateTexts)],
    },
  ])('answers the same one for a proof, a build, and a run of tests of $title', async ({ packages }) =>
  {
    const digest = await computeSpecDigest({ packages: packages });

    expect(await computeSpecDigest({ packages: packages, buildLayout: buildToolProject })).toBe(digest);
    expect(await computeSpecDigest({ packages: packages, buildLayout: buildTestLayout })).toBe(digest);
  });

  it.each([
    { title: 'a file of tests/', files: { 'tests/volume.rt': '#[test]\nfn is_loud() {}\n' } },
    { title: 'a file of Bazel', files: { 'src/BUILD.bazel': 'exports_files(["lib.rt"])\n' } },
    { title: 'a file outside the sources', files: { 'README.md': 'a text' } },
  ])('answers the same one with $title, which no proof reads', async ({ files }) =>
  {
    const packages = [greetingPackage, addFiles(shoutPackage, files)];
    const digest = await computeSpecDigest({ packages: specPackages });

    expect(await computeSpecDigest({ packages: packages })).toBe(digest);
    expect(await computeSpecDigest({ packages: packages, buildLayout: buildTestLayout })).toBe(digest);
  });

  it('answers another one for each change of what a proof rests on', async () =>
  {
    const table = 'a text';
    const programs = { serve: 'fn main() {}\n' };
    const shoutWithUnusedCratePackage = addInternalCrates(shoutPackage, unusedCrateTexts);
    const digests = await Promise.all([
      computeSpecDigest({ packages: specPackages }),
      computeSpecDigest({
        packages: [greetingPackage, addFiles(shoutPackage, { 'src/lib.rt': `${shoutPackage.files['src/lib.rt']} ` })],
      }),
      computeSpecDigest({ packages: [greetingPackage, addFiles(shoutPackage, { 'src/a.txt': table })] }),
      computeSpecDigest({ packages: [greetingPackage, addFiles(shoutPackage, { 'src/b.txt': table })] }),
      computeSpecDigest({ packages: [addFiles(greetingPackage, { 'src/a.txt': table }), shoutPackage] }),
      computeSpecDigest({ packages: specPackages, changeProject: changeRoot({ axioms: ['loudness'] }) }),
      computeSpecDigest({ packages: specPackages, changeProject: changeRoot({ unprovedModules: ['loudness'] }) }),
      computeSpecDigest({ packages: specPackages, changeProject: changeRoot({ dependencyNames: [] }) }),
      computeSpecDigest({
        packages: specPackages,
        changeProject: changeRoot({ version: versionSchema.parse('1.2.1') }),
      }),
      computeSpecDigest({ packages: [greetingPackage, addPrograms(shoutPackage, programs)] }),
      computeSpecDigest({ packages: specPackages, changeProject: buildFaultyProject }),
      computeSpecDigest({ packages: [greetingPackage, shoutWithUnusedCratePackage] }),
      computeSpecDigest({
        packages: specPackages,
        changeProject: changeRoot({ internalCrates: { found: [], faults: ['crates/a is no crate'] } }),
      }),
      computeSpecDigest({
        packages: [greetingPackage, addFiles(shoutWithUnusedCratePackage, { 'crates/codec/src/a.txt': table })],
      }),
      computeSpecDigest({
        packages: specPackages,
        basis: { compilerIntegrity: buildSpecIntegrity('o') },
      }),
      computeSpecDigest({
        packages: specPackages,
        basis: { proofSystem: { ...specBasis.proofSystem, methodVersion: 3 } },
      }),
    ]);

    expect(new Set(digests).size).toBe(digests.length);
  });
});

describe('writeBuiltCrates', () =>
{
  const writeSpecCrates = async (
    builtCrates: BuiltCrate[],
  ): Promise<{ written: Awaited<ReturnType<typeof writeBuiltCrates>>; orders: TakeOrders; folders: ToolFolders; }> =>
  {
    const folders = getToolFolders(join(await createTemporaryFolder(), 'work'), join);
    const orders = buildTakeOrders({
      toolPath: toolPathSchema.parse('/in/toolchain/cargo_rattle.py'),
      builtCratesFolderPath: toolPathSchema.parse('/in/work/built'),
      builtCrates: builtCrates,
    });
    const written = await writeBuiltCrates({ builtCrates: builtCrates, orders: orders, folders: folders });

    return { written: written, orders: orders, folders: folders };
  };

  // The bytes of each file as latin1, so a packed one loses none.
  const loadFolderTexts = async (folderPath: string): Promise<Record<string, string>> =>
  {
    const texts: Record<string, string> = {};

    for (const filePath of await listFolderFilePaths(folderPath))
    {
      texts[filePath] = await readFile(join(folderPath, filePath), 'latin1');
    }

    return texts;
  };

  it('unpacks each crate beside the orders where the tool looks, and leaves the given files as they were', async () =>
  {
    // More than are unpacked at once.
    const names = ['acme__base', 'acme__base___table', 'acme__a', 'acme__b', 'acme__c', 'acme__d'];
    const builtCrates = await Promise.all(names.map((name) => createSpecBuiltCrate(name)));
    const givenTexts = await Promise.all(builtCrates.map((builtCrate) => loadFolderTexts(builtCrate.folderPath)));
    const { written, orders, folders } = await writeSpecCrates(builtCrates);
    const expectedTexts: Record<string, string> = { 'orders.json': JSON.stringify(orders) };

    for (const builtCrate of builtCrates)
    {
      for (const fileName of listBuiltFileNames(builtCrate.name))
      {
        expectedTexts[`${builtCrate.name}/${fileName}`] = getSpecBuiltFileText(fileName);
      }
    }

    expect(written).toEqual({ success: true, value: null });
    expect(await loadFolderTexts(folders.builtCratesFolderPath)).toEqual(expectedTexts);
    expect(await Promise.all(builtCrates.map((builtCrate) => loadFolderTexts(builtCrate.folderPath)))).toEqual(
      givenTexts,
    );
  });

  it('refuses a link in the folder, also one to a file of the right bytes', async () =>
  {
    const builtCrate = await createSpecBuiltCrate('acme__base');
    const linkPath = join(builtCrate.folderPath, 'acme__base.rtc.zst');
    const targetPath = join(await createTemporaryFolder(), 'acme__base.rtc.zst');

    await rename(linkPath, targetPath);
    await symlink(targetPath, linkPath);

    expect((await writeSpecCrates([builtCrate])).written).toMatchObject({
      success: false,
      error: {
        code: 'build-failed',
        message:
          'cargo-rattle prove failed for a cause outside the sources of the project: the built crate acme__base has acme__base.rtc.zst, which is no regular file',
      },
    });
  });

  const packedText = zstdCompressSync(getSpecBuiltFileText('acme__base.rtc'));
  const changedText = getSpecBuiltFileText('acme__base.rtc').replace('content', 'Content');
  const sizeBytes = getSpecBuiltFileText('acme__base.rtc').length;
  // Node.js 22 ends the stream of a frame that breaks off without an error, so there the missing bytes alone tell.
  const brokenFrameError = process.versions.node.startsWith('22.')
    ? {
      code: 'integrity-mismatch',
      message: `rattlebell got ${sizeBytes - 4} bytes of the file acme__base.rtc of the built crate acme__base, but`,
    }
    : {
      code: 'internal',
      message: 'Reading the file acme__base.rtc of the built crate acme__base failed: unexpected end of file.',
    };

  it.each([
    {
      title: 'unpacks to other bytes than its integrity names',
      packedBytes: zstdCompressSync(changedText),
      code: 'integrity-mismatch',
      message: 'rattlebell got the file acme__base.rtc of the built crate acme__base with the integrity',
    },
    {
      title: 'unpacks to fewer bytes than its size',
      packedBytes: zstdCompressSync('other bytes'),
      code: 'integrity-mismatch',
      message:
        `rattlebell got 11 bytes of the file acme__base.rtc of the built crate acme__base, but ${sizeBytes} were`,
    },
    {
      title: 'is not packed',
      packedBytes: Buffer.from(getSpecBuiltFileText('acme__base.rtc')),
      code: 'internal',
      message: 'Reading the file acme__base.rtc of the built crate acme__base failed: Unknown frame descriptor.',
    },
    {
      title: 'ends before its frame does',
      packedBytes: packedText.subarray(0, -4),
      code: brokenFrameError.code,
      message: brokenFrameError.message,
    },
  ])('refuses a file that $title, and writes no orders', async ({ packedBytes, code, message }) =>
  {
    const builtCrate = await createSpecBuiltCrate('acme__base');

    await writeFile(join(builtCrate.folderPath, 'acme__base.rtc.zst'), packedBytes);

    const { written, folders } = await writeSpecCrates([builtCrate]);

    expect(written).toMatchObject({
      success: false,
      error: { code: code, message: expect.stringContaining(message) as unknown },
    });
    expect(await readdir(folders.builtCratesFolderPath)).toEqual(['acme__base']);
  });

  it('stops a file that unpacks to more than its size there, and writes none of what follows', async () =>
  {
    const builtCrate = await createSpecBuiltCrate('acme__base');
    const unpackedSizeBytes = 64 * 1024 * 1024;

    await writeFile(
      join(builtCrate.folderPath, 'acme__base.rtc.zst'),
      zstdCompressSync(Buffer.alloc(unpackedSizeBytes)),
    );

    const { written, folders } = await writeSpecCrates([builtCrate]);
    const { size } = await stat(join(folders.builtCratesFolderPath, 'acme__base', 'acme__base.rtc'));

    expect(written).toMatchObject({
      success: false,
      error: {
        code: 'integrity-mismatch',
        message:
          `rattlebell got more than the ${sizeBytes} bytes expected of the file acme__base.rtc of the built crate acme__base.`,
      },
    });
    expect(size).toBeLessThanOrEqual(sizeBytes);
  });

  it('writes over no file that stands where one unpacks', async () =>
  {
    const builtCrate = await createSpecBuiltCrate('acme__base');
    const { orders, folders } = await writeSpecCrates([builtCrate]);
    const standingTexts = await loadFolderTexts(folders.builtCratesFolderPath);

    expect(await writeBuiltCrates({ builtCrates: [builtCrate], orders: orders, folders: folders })).toMatchObject({
      success: false,
      error: {
        code: 'internal',
        message: expect.stringContaining(
          'Writing the file acme__base.rti of the built crate acme__base failed: EEXIST',
        ) as unknown,
      },
    });
    expect(await loadFolderTexts(folders.builtCratesFolderPath)).toEqual(standingTexts);
  });

  // The rights of a file stop neither root nor a user of Windows.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says that a file cannot be read, and waits for no end of it',
    async () =>
    {
      const builtCrate = await createSpecBuiltCrate('acme__base');

      await chmod(join(builtCrate.folderPath, 'acme__base.rtc.zst'), 0o000);

      expect((await writeSpecCrates([builtCrate])).written).toMatchObject({
        success: false,
        error: {
          code: 'internal',
          message: expect.stringContaining('Reading the file acme__base.rtc of the built crate acme__base') as unknown,
        },
      });
    },
  );

  it('says that the folder of a crate cannot be read, with its path and the system code', async () =>
  {
    const folderPath = join(await createTemporaryFolder(), 'missing');

    const { written } = await writeSpecCrates([{ ...buildSpecBuiltCrate('acme__base'), folderPath: folderPath }]);

    expect(written).toMatchObject({
      success: false,
      error: {
        code: 'file-system-failed',
        message:
          `rattlebell could not read the folder of the built crate acme__base ${folderPath}: the file system answered ENOENT.`,
      },
    });
  });
});

describe('loadSourceTexts', () =>
{
  it('reads each file out of the project the tool read, by the path the tool names it by', async () =>
  {
    const { project, folders } = await createSpecProject();

    await writeSpecProject(buildToolProject(project), folders);

    expect(await loadSourceTexts(folders, ['acme__shout/src/lib.rt'])).toEqual({
      success: true,
      value: new Map([['acme__shout/src/lib.rt', shoutPackage.files['src/lib.rt']]]),
    });
  });

  it('says that a file cannot be read, with its path in the message alone and the system code', async () =>
  {
    const folders = getToolFolders(await createTemporaryFolder(), join);
    const filePath = join(folders.projectFolderPath, 'acme__shout', 'src', 'lib.rt');

    expect(await loadSourceTexts(folders, ['acme__shout/src/lib.rt'])).toMatchObject({
      success: false,
      error: {
        code: 'file-system-failed',
        message: `rattlebell could not read the source file ${filePath}: the file system answered ENOENT.`,
        fix:
          'Find why the file system answered ENOENT for the path the message names, such as missing permissions. Fix that cause, then run the same command again.',
      },
    });
  });
});

describe('loadToolText', () =>
{
  it('answers the text of the file, and null where there is none', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const recordPath = join(folderPath, 'record.json');

    await writeFile(recordPath, '{}');

    expect(await loadToolText({ subject: 'the record of the proof', path: recordPath })).toEqual({
      success: true,
      value: '{}',
    });
    expect(await loadToolText({ subject: 'the recipe', path: join(folderPath, 'recipe.json') })).toEqual({
      success: true,
      value: null,
    });
  });

  it('says that the file cannot be read, with its path and the system code', async () =>
  {
    const recordPath = join(await createTemporaryFolder(), 'record.json');

    await mkdir(recordPath);

    expect(await loadToolText({ subject: 'the record of the proof', path: recordPath })).toMatchObject({
      success: false,
      error: {
        code: 'file-system-failed',
        message: `rattlebell could not read the record of the proof ${recordPath}: the file system answered EISDIR.`,
      },
    });
  });
});
