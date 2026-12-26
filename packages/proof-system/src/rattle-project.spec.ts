import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { ProofCrate } from './proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { rattleManifestSchema } from '@rattlebell/contract/rattle-manifest';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it, onTestFinished } from 'vitest';

import { buildToolProject } from './cargo-rattle/tool-project.ts';
import { buildRattleManifest, copyCrateSources } from './rattle-project.ts';

const buildSpecCrate = (params: {
  name: string;
  kind: ProofCrate['kind'];
  folderPath?: string;
  dependencyNames?: string[];
}): ProofCrate =>
{
  return {
    name: packageNameSchema.parse(params.name),
    version: versionSchema.parse('1.2.0'),
    kind: params.kind,
    folderPath: params.folderPath ?? `/packages/${params.name}`,
    rootFilePath: params.kind === 'program' ? 'src/main.rt' : 'src/lib.rt',
    dependencyNames: (params.dependencyNames ?? []).map((name) => packageNameSchema.parse(name)),
    unprovedModules: [],
    axioms: [],
  };
};

const createSpecFolder = async (): Promise<string> =>
{
  const folderPath = await mkdtemp(join(tmpdir(), 'rattle-project-spec-'));

  onTestFinished(async () =>
  {
    await rm(folderPath, { recursive: true, force: true });
  });

  return folderPath;
};

const writeSpecFiles = async (folderPath: string, filePaths: string[]): Promise<void> =>
{
  for (const filePath of filePaths)
  {
    await mkdir(dirname(join(folderPath, filePath)), { recursive: true });
    await writeFile(join(folderPath, filePath), `the text of ${filePath}`);
  }
};

const geometry = buildSpecCrate({ name: 'geometry', kind: 'library' });
const app = buildSpecCrate({ name: 'app', kind: 'program', dependencyNames: ['geometry'] });

describe('buildRattleManifest', () =>
{
  it('names each crate at the path the caller gives, with std before its dependencies', () =>
  {
    const manifest = buildRattleManifest(
      { crates: [geometry, app] },
      (crate) => crate.name === app.name ? '.' : `copies/${crate.name}`,
    );

    expect(rattleManifestSchema.parse(manifest)).toEqual({
      name: 'app',
      version: '1.2.0',
      crates: {
        geometry: { path: 'copies/geometry', deps: ['std'] },
        app: { path: '.', deps: ['std', 'geometry'] },
      },
    });
  });

  it('names no generated program for a library at the root', () =>
  {
    const manifest = buildRattleManifest({ crates: [geometry] }, () => '.');

    expect(Object.keys(manifest.crates)).toEqual(['geometry']);
  });
});

describe('buildToolProject', () =>
{
  it('writes the manifest of a run with each crate, and the program above a library, in a folder of its name', () =>
  {
    const toolProject = buildToolProject({ crates: [geometry] });

    expect(JSON.parse(toolProject.generatedFiles[0]?.text ?? '')).toEqual({
      name: 'geometry',
      version: '1.2.0',
      crates: {
        geometry: { path: 'geometry', deps: ['std'] },
        proof_root: { path: 'proof_root', deps: ['std', 'geometry'] },
      },
    });
  });
});

describe('copyCrateSources', () =>
{
  it('copies the sources a proof reads and answers their paths', async () =>
  {
    const folderPath = await createSpecFolder();
    const packageFolderPath = join(folderPath, 'package');
    const copyFolderPath = join(folderPath, 'copy');

    await writeSpecFiles(packageFolderPath, [
      'src/lib.rt',
      'src/main.rt',
      'src/shapes/circle.rt',
      'proofs/Lib.antt',
      'README.md',
      'src/notes.md',
      'rattlebell.json',
    ]);
    await symlink(join(packageFolderPath, 'README.md'), join(packageFolderPath, 'src', 'linked.rt'));

    const copiedPaths = await copyCrateSources(
      buildSpecCrate({ name: 'geometry', kind: 'library', folderPath: packageFolderPath }),
      copyFolderPath,
    );
    const entries = await readdir(copyFolderPath, { recursive: true, withFileTypes: true });

    expect(copiedPaths.toSorted()).toEqual(['proofs/Lib.antt', 'src/lib.rt', 'src/shapes/circle.rt']);
    expect(entries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name).toSorted()).toEqual([
      'Lib.antt',
      'circle.rt',
      'lib.rt',
    ]);
    expect(await readFile(join(copyFolderPath, 'src', 'lib.rt'), 'utf8')).toBe('the text of src/lib.rt');
  });
});
