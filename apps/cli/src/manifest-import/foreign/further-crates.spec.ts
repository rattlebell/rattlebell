import { describe, expect, it } from 'vitest';

import { listLackedDependencyDecisions } from './further-crates.ts';
import { buildForeignDependency } from './package.fixtures.ts';

const bits = buildForeignDependency({ crateName: 'bits' });
const demo = buildForeignDependency({ crateName: 'demo', source: { kind: 'same-folder' } });

describe('listLackedDependencyDecisions', () =>
{
  it('names each dependency the package lacks', () =>
  {
    const lackedNames = ['args', 'text', 'paths', 'words', 'time', 'json', 'http'];
    const dependencies = [demo, bits, ...lackedNames.map((name) => buildForeignDependency({ crateName: name }))];

    expect(listLackedDependencyDecisions({
      crateName: 'cli',
      dependencies: dependencies,
      packageCrateNames: new Set(['bits']),
    })).toEqual([{
      key: 'dependencies',
      text:
        'The crate "cli" in the same folder also depends on "args", "text", "paths", "words", "time", "json", "http", so add what it needs if you keep it in this package',
    }]);
  });

  it('answers none where the package has them all', () =>
  {
    expect(listLackedDependencyDecisions({
      crateName: 'cli',
      dependencies: [demo, bits],
      packageCrateNames: new Set(['bits']),
    })).toEqual([]);
  });
});
