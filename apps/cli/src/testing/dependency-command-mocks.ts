import { vi } from 'vitest';

import type * as LinksModule from '../lib/links.ts';

// Puts the fakes of dependency-commands.ts in the place of the modules an install writes through, and of the review that
// starts a compiler. A spec imports this file for its side effect before every other relative import, because a fake
// counts only for a module that loads later.
vi.mock('../lib/project.ts', async () =>
{
  const kit = await import('./dependency-commands.ts');

  return kit.fakeProjectModule;
});
vi.mock('../lib/lockfile.ts', async () =>
{
  const kit = await import('./dependency-commands.ts');

  return kit.fakeLockfileModule;
});
vi.mock('../lib/links.ts', async (importOriginal) =>
{
  const kit = await import('./dependency-commands.ts');

  return { ...await importOriginal<typeof LinksModule>(), ...kit.fakeLinkFunctions };
});
vi.mock('../commands/review-capabilities.ts', async () =>
{
  const kit = await import('./dependency-commands.ts');

  return kit.fakeReviewModule;
});
