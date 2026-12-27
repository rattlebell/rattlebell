import { join } from 'node:path';

import { loadManifestVersion } from '@rattlebell/release/manifest-version';

import {
  findChangelogSection,
  findUnreleasedEntries,
  formatChangelogSection,
  insertChangelogSection,
} from './changelog.ts';
import { loadChangelog, loadMergedPullRequests, saveChangelog } from './checkout.ts';

const version = await loadManifestVersion(join(import.meta.dirname, '..', 'package.json'));
const changelog = await loadChangelog();
const entries = findUnreleasedEntries({ changelog: changelog, mergedPullRequests: loadMergedPullRequests() });
const section = formatChangelogSection({ version: version, entries: entries });

if (findChangelogSection(changelog, version) === null)
{
  console.log(section);
  await saveChangelog(insertChangelogSection(changelog, section));
}
else if (entries.length === 0)
{
  console.log(
    `apps/cli/CHANGELOG.md holds the section of ${version} and names every merged pull request the changelog reads, so nothing was written.`,
  );
}
else
{
  console.log(section);
  console.log('');
  console.log(
    `apps/cli/CHANGELOG.md already holds the section of ${version}, so nothing was written. Above stands what it does not name yet: copy those lines by hand.`,
  );
  process.exitCode = 1;
}
