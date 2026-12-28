import { describe, it } from 'vitest';

import { runnerCases } from './runner-cases.ts';

describe('runnerCases', () =>
{
  it.each(Object.entries(runnerCases))('%s', async (_name, holdCase) =>
  {
    await holdCase();
  });
});
