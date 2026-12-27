import { removeTemporaryFolders } from '@rattlebell/archive/archive.fixtures';
import { afterEach, describe, it } from 'vitest';

import { runnerCases } from './runner-cases.ts';

afterEach(async () =>
{
  await removeTemporaryFolders();
});

describe('runnerCases', () =>
{
  it.each(Object.entries(runnerCases))('%s', async (_name, holdCase) =>
  {
    await holdCase();
  });
});
