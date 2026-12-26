import { vi } from 'vitest';

// Puts the fakes of dependency-commands.ts in the place of the modules an install writes through. A spec imports this
// file for its side effect before every other relative import, because a fake counts only for a module that loads later.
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
vi.mock('../lib/links.ts', async () =>
{
  const kit = await import('./dependency-commands.ts');

  return kit.fakeLinksModule;
});
vi.mock('../lib/rattle-manifest-file.ts', async () =>
{
  const kit = await import('./dependency-commands.ts');

  return kit.fakeRattleManifestFileModule;
});
