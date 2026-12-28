import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { describe, expect, it } from 'vitest';

import { buildBellArguments } from './bell-arguments.ts';

describe('buildBellArguments', () =>
{
  it('names no registry where it is the one bell asks by default', () =>
  {
    expect(buildBellArguments({ kind: 'install' }, DEFAULT_REGISTRY_URL)).toEqual(['install']);
    expect(buildBellArguments({ kind: 'outdated' }, DEFAULT_REGISTRY_URL)).toEqual(['outdated']);
  });

  it('names another registry before the separator, behind which the typed text is no option', () =>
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
