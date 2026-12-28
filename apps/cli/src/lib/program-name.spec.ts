import { describe, expect, it } from 'vitest';

import { findProgramName } from './program-name.ts';

describe('findProgramName', () =>
{
  it.each<{ env: Record<string, string>; calledPath: string; name: string; }>([
    { env: {}, calledPath: '/usr/local/bin/b', name: 'b' },
    { env: {}, calledPath: '/usr/local/bin/bell', name: 'bell' },
    { env: {}, calledPath: '/usr/local/bin/rattlebell', name: 'bell' },
    { env: {}, calledPath: '/opt/bell/dist/bell.mjs', name: 'bell' },
    { env: { RATTLEBELL_CALLED_AS: 'b' }, calledPath: '/opt/bell/dist/bell.mjs', name: 'b' },
    { env: { RATTLEBELL_CALLED_AS: 'bell' }, calledPath: '/opt/bell/dist/bell.mjs', name: 'bell' },
  ])('answers $name for $calledPath with $env', (example) =>
  {
    expect(findProgramName({ env: example.env, calledPath: example.calledPath })).toBe(example.name);
  });
});
