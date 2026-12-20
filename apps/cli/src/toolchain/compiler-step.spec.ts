import { describe, expect, it } from 'vitest';

import { buildCompilerEnv } from './compiler-step.ts';

describe('buildCompilerEnv', () =>
{
  it('drops every RATTLEBELL_ variable and keeps the others', () =>
  {
    const env = buildCompilerEnv({
      RATTLEBELL_TOKEN: 'secret',
      RATTLEBELL_REGISTRY: 'https://registry.example.com',
      PATH: '/usr/bin',
      SPEC_EXIT_CODE: '0',
    });

    expect(env).toEqual({ PATH: '/usr/bin', SPEC_EXIT_CODE: '0' });
  });
});
