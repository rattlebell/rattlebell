import { findChangelogSection } from './changelog.ts';
import { loadChangelog } from './checkout.ts';

const version = process.argv[2];

if (version === undefined)
{
  throw new Error('Run it as node apps/cli/release/print-changelog-section.ts <version>.');
}

const section = findChangelogSection(await loadChangelog(), version);

if (section === null)
{
  throw new Error(`apps/cli/CHANGELOG.md holds no section of the version ${version}.`);
}

console.log(section);
