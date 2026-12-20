import { loadCliVersion } from '../src/cli-version.ts';
import {
  findUnreleasedEntries,
  formatChangelogSection,
  hasChangelogSection,
  insertChangelogSection,
} from './changelog.ts';
import { loadChangelog, loadMergedPullRequests, saveChangelog } from './checkout.ts';

const version = await loadCliVersion();
const changelog = await loadChangelog();
const entries = findUnreleasedEntries({ changelog: changelog, mergedPullRequests: loadMergedPullRequests() });
const section = formatChangelogSection({ version: version, entries: entries });

if (!hasChangelogSection(changelog, version))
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
