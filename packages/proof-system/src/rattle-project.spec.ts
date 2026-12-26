import { rattleManifestSchema } from '@rattlebell/contract/rattle-manifest';
import { describe, expect, it } from 'vitest';

import { buildSpecCrate } from './proof-crate.fixtures.ts';
import { buildRattleManifest } from './rattle-project.ts';

const geometry = buildSpecCrate('geometry');
const app = buildSpecCrate('app', { kind: 'program', rootFilePath: 'src/main.rt', dependencyNames: ['geometry'] });

describe('buildRattleManifest', () =>
{
  it('names each crate at the path the caller gives, with std before its dependencies', () =>
  {
    const manifest = buildRattleManifest(
      { crates: [geometry, app] },
      (crate, rootCrate) => crate.name === rootCrate.name ? '.' : `copies/${crate.name}`,
    );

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
    const manifest = buildRattleManifest({ crates: [geometry] }, () => '.');

    expect(Object.keys(manifest.crates)).toEqual(['geometry']);
  });
});
