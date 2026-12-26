import { describe, expect, it } from 'vitest';

import { findProgramName } from './program-name.ts';

describe('findProgramName', () =>
{
  it.each<{ env: Record<string, string>; scriptPath: string; name: string; }>([
    { env: {}, scriptPath: '/usr/local/bin/b', name: 'b' },
    { env: {}, scriptPath: '/usr/local/bin/bell', name: 'bell' },
    { env: {}, scriptPath: '/usr/local/bin/rattlebell', name: 'bell' },
    { env: {}, scriptPath: '/opt/bell/dist/bell.mjs', name: 'bell' },
    { env: { RATTLEBELL_CALLED_AS: 'b' }, scriptPath: '/opt/bell/dist/bell.mjs', name: 'b' },
    { env: { RATTLEBELL_CALLED_AS: 'bell' }, scriptPath: '/opt/bell/dist/bell.mjs', name: 'bell' },
  ])('answers $name for $scriptPath with $env', (example) =>
  {
    expect(findProgramName({ env: example.env, scriptPath: example.scriptPath })).toBe(example.name);
  });
});
