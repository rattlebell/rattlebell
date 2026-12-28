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
});
