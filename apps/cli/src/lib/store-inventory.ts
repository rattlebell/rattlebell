import type { BellResult } from '@rattlebell/contract/errors';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { compareVersions } from '@rattlebell/contract/versions';

import type { LinkedProject, PackageStore, StoredEntry } from './store.ts';

import { loadCrateLinkTargets } from './links.ts';

export const compareStoredEntries = (left: StoredEntry, right: StoredEntry): number =>
{
  const byName = compareCodeUnits(left.name, right.name);

  if (byName !== 0)
  {
    return byName;
  }

  if (left.kind === 'version' && right.kind === 'version')
  {
    const byVersion = compareVersions(left.version, right.version);

    return byVersion !== 0 ? byVersion : compareCodeUnits(left.integrity ?? '', right.integrity ?? '');
  }

  if (left.kind === 'remains' && right.kind === 'remains')
  {
    return compareCodeUnits(left.folderName, right.folderName);
  }

  return left.kind === 'version' ? -1 : 1;
};

type StoreInventory = {
  storedEntries: StoredEntry[];
  linkedProjects: LinkedProject[];
  // A project counts once per real version folder, however many links reach it.
  projectsByTarget: Map<string, Set<string>>;
};

// List and prune have to agree about which copies the projects use. Read the store first, so a version an install
// adds after this listing is never considered for pruning.
export const loadStoreInventory = async (store: PackageStore): Promise<BellResult<StoreInventory>> =>
{
  const storedEntries = await store.loadStoredEntries();

  if (!storedEntries.success)
  {
    return storedEntries;
  }

  const linkedProjects = await store.loadLinkedProjects();

  if (!linkedProjects.success)
  {
    return linkedProjects;
  }

  const projectsByTarget = new Map<string, Set<string>>();

  for (const project of linkedProjects.value)
  {
    if (project.kind === 'gone')
    {
      continue;
    }

    const targets = await loadCrateLinkTargets(project.projectFolderPath);

    if (!targets.success)
    {
      return targets;
    }

    for (const target of targets.value)
    {
      const paths = projectsByTarget.get(target.realPath) ?? new Set<string>();
      paths.add(project.projectFolderPath);
      projectsByTarget.set(target.realPath, paths);
    }
  }

  return {
    success: true,
    value: {
      storedEntries: storedEntries.value,
      linkedProjects: linkedProjects.value,
      projectsByTarget: projectsByTarget,
    },
  };
};
