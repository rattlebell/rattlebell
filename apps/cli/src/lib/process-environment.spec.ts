import { afterEach, describe, expect, it, vi } from 'vitest';

import { readProcessEnvironment } from './process-environment.ts';

describe('readProcessEnvironment', () =>
{
  afterEach(() =>
  {
    vi.unstubAllEnvs();
  });

  it('answers each variable that is set, also one with an empty value', () =>
  {
    vi.stubEnv('RATTLEBELL_SPEC_SET', 'spec');
    vi.stubEnv('RATTLEBELL_SPEC_EMPTY', '');
    vi.stubEnv('RATTLEBELL_SPEC_UNSET', undefined);

    const env = readProcessEnvironment();

    expect(env).toMatchObject({ RATTLEBELL_SPEC_SET: 'spec', RATTLEBELL_SPEC_EMPTY: '' });
    expect(env).not.toHaveProperty('RATTLEBELL_SPEC_UNSET');
  });
});
