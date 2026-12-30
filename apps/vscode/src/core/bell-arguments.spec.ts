import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { describe, expect, it } from 'vitest';

import { buildBellArguments } from './bell-arguments.ts';

describe('buildBellArguments', () =>
{
  it('names the registry also where it is the one bell asks by default', () =>
  {
    const registryArguments = ['--registry', DEFAULT_REGISTRY_URL];

    expect(buildBellArguments({ kind: 'install' }, DEFAULT_REGISTRY_URL)).toEqual(['install', ...registryArguments]);
    expect(buildBellArguments({ kind: 'outdated' }, DEFAULT_REGISTRY_URL)).toEqual(['outdated', ...registryArguments]);
    expect(buildBellArguments({ kind: 'add', packageText: '@acme/http' }, DEFAULT_REGISTRY_URL)).toEqual([
      'add',
      ...registryArguments,
      '--',
      '@acme/http',
    ]);
  });

  it('names the registry before the separator, behind which the typed text is no option', () =>
  {
    expect(buildBellArguments({ kind: 'add', packageText: '--unsafe' }, 'https://registry.example')).toEqual([
      'add',
      '--registry',
      'https://registry.example',
      '--',
      '--unsafe',
    ]);
  });

  it('reads the tree and the chains of a package offline', () =>
  {
    const options = ['--registry', DEFAULT_REGISTRY_URL, '--offline'];

    expect(buildBellArguments({ kind: 'tree' }, DEFAULT_REGISTRY_URL)).toEqual(['tree', ...options]);
    expect(buildBellArguments({ kind: 'why', packageText: '@acme/http' }, DEFAULT_REGISTRY_URL)).toEqual([
      'why',
      ...options,
      '--',
      '@acme/http',
    ]);
  });

  it('shows the dependents of a package offline and passes the name as a positional argument', () =>
  {
    for (const name of ['@acme/http', 'indirect', '--help'])
    {
      expect(buildBellArguments({ kind: 'dependents', packageText: name }, 'https://registry.example')).toEqual([
        'tree',
        '--invert',
        '--registry',
        'https://registry.example',
        '--offline',
        '--',
        name,
      ]);
    }
  });

  it('keeps a typed name that looks like an option behind the separator for why', () =>
  {
    expect(buildBellArguments({ kind: 'why', packageText: '--help' }, DEFAULT_REGISTRY_URL).slice(-2))
      .toEqual(['--', '--help']);
  });
});
