import { rattleManifestSchema } from '@rattlebell/contract/rattle-manifest';
import { describe, expect, it } from 'vitest';

import { buildSpecProgram } from './cargo-rattle/spec-project.fixtures.ts';
import { noPackagePrograms } from './package-programs.ts';
import { buildSpecCrate } from './proof-crate.fixtures.ts';
import { buildRattleManifest } from './rattle-project.ts';

const geometry = buildSpecCrate('geometry');
const app = buildSpecCrate('app', { kind: 'program', rootFilePath: 'src/main.rt', dependencyNames: ['geometry'] });

const specPaths: Parameters<typeof buildRattleManifest>[1] = {
  getPackagePath: (crate, rootCrate) => crate.name === rootCrate.name ? '.' : `copies/${crate.name}`,
  getProgramPath: (program) => program.folderPath,
};

describe('buildRattleManifest', () =>
{
  it('names each crate at the path the caller gives, with std before its dependencies', () =>
  {
    const manifest = buildRattleManifest({ crates: [geometry, app], programs: noPackagePrograms }, specPaths);

    expect(rattleManifestSchema.parse(manifest)).toEqual({
      name: 'app',
      version: '1.0.0',
      crates: {
        geometry: { path: 'copies/geometry', deps: ['std'] },
        app: { path: '.', deps: ['std', 'geometry'] },
      },
    });
  });

  it('names no generated program for a library at the root', () =>
  {
    const manifest = buildRattleManifest({ crates: [geometry], programs: noPackagePrograms }, specPaths);

    expect(Object.keys(manifest.crates)).toEqual(['geometry']);
  });

  it('names a program beside the root as a crate that uses it, by another name where a crate has its own', () =>
  {
    const shapes = buildSpecCrate('shapes', { dependencyNames: ['geometry'] });
    const manifest = buildRattleManifest({
      crates: [geometry, shapes],
      programs: { found: [buildSpecProgram('serve'), buildSpecProgram('shapes')], faults: [] },
    }, specPaths);

    expect(rattleManifestSchema.parse(manifest).crates).toEqual({
      geometry: { path: 'copies/geometry', deps: ['std'] },
      shapes: { path: '.', deps: ['std', 'geometry'] },
      serve: { path: 'bins/serve', deps: ['std', 'geometry', 'shapes'] },
      program: { path: 'bins/shapes', deps: ['std', 'geometry', 'shapes'] },
    });
  });

  it('gives a program beside a root that is one the dependencies of the package alone', () =>
  {
    const manifest = buildRattleManifest({
      crates: [geometry, app],
      programs: { found: [buildSpecProgram('serve')], faults: [] },
    }, specPaths);

    expect(rattleManifestSchema.parse(manifest).crates).toMatchObject({
      serve: { path: 'bins/serve', deps: ['std', 'geometry'] },
    });
  });
});
