import { toShortLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { ImportedDependency, ImportReport, UndecidedDependency } from '../manifest-import/import-draft.ts';
import type { Block, RichText, StatusRow } from './blocks.ts';

import { formatCount } from '../lib/format-count.ts';
import { buildAside, buildStatus, buildStatusRow, parseProse } from './blocks.ts';

const toolNames: Record<ImportReport['tool'], string> = {
  'cargo-rattle': 'cargo-rattle',
  'maraca': 'Maraca',
  'rattlery': 'Rattlery',
  'bazel': 'Bazel',
};

const reasonTexts: Record<UndecidedDependency['reason'], string> = {
  'no-owner-named': 'the files name no owner on GitHub, and a name alone proves no package',
  'no-package': 'the registry holds no package of this name',
  'other-owner': 'the package of this name belongs to another owner',
  'several-packages': 'its owner has two packages this can be',
  'no-version-in-range': 'the package has no published version in the range',
  'no-version-ready': 'the files name no versions, and none of the package is proved and old enough yet',
  'range-not-read': 'bell cannot read its versions',
  'folder-not-named': 'it is a further crate of the package in that folder, and the files do not name its own folder',
  'no-package-name': 'its name is no package name of rattlebell',
  'same-folder': 'it stands in the folder of the package itself, and a folder holds one crate',
  'registry-not-reached': 'the registry did not answer',
};

const listReadRows = (report: ImportReport): StatusRow[] =>
{
  const lines: RichText[] = report.unreadManifests.length === 0
    ? []
    : [buildAside(`Not read: ${report.unreadManifests.join(', ')}`)];

  return [
    buildStatusRow({
      state: 'done',
      title: `Read ${report.readFiles.join(', ')} of ${toolNames[report.tool]}`,
      lines: lines,
    }),
  ];
};

const formatDependency = (dependency: ImportedDependency): string =>
{
  const name = formatPackageDisplayName(dependency.name);

  if (dependency.kind === 'registry')
  {
    return `${name} ${dependency.range}`;
  }

  const pathText = `${name} at ${toShortLine(dependency.path)}`;

  return dependency.range === null ? pathText : `${pathText}, ${dependency.range}`;
};

const listTakenRows = (report: ImportReport): StatusRow[] =>
{
  const lines: RichText[] = report.dependencies.map(formatDependency);

  if (report.libraryCrates.length > 0)
  {
    lines.push(buildAside(`Part of the toolchain: ${report.libraryCrates.map(toShortLine).join(', ')}`));
  }

  return lines.length === 0
    ? []
    : [
      buildStatusRow({
        state: 'done',
        title: `Took ${formatCount(report.dependencies.length, 'dependency', 'dependencies')}`,
        lines: lines,
      }),
    ];
};

const listUndecidedLines = (undecided: UndecidedDependency): RichText[] =>
{
  const requirementText = undecided.requirement === null ? '' : ` ${toShortLine(undecided.requirement)}`;
  const originText = undecided.origin === null ? '' : ` from ${toShortLine(undecided.origin)}`;

  return [
    `${toShortLine(undecided.crateName)}${requirementText}${originText}: ${reasonTexts[undecided.reason]}`,
    ...undecided.candidates.map((candidate) =>
    {
      const nameText = formatPackageDisplayName(candidate.name);

      return parseProse(`If it is ${nameText} ${candidate.latestVersion}, run \`${candidate.addCall}\``);
    }),
  ];
};

const listAttentionBlocks = (title: string, lines: RichText[]): Block[] =>
{
  return lines.length === 0 ? [] : [buildStatus({ state: 'attention', title: title, lines: lines })];
};

// What an import read and took, then what is left for the user.
export const listImportBlocks = (report: ImportReport): Block[] =>
{
  return [
    { kind: 'status', rows: [...listReadRows(report), ...listTakenRows(report)], body: [] },
    ...listAttentionBlocks(
      `To decide in rattlebell.json: ${formatCount(report.decisions.length, 'point', 'points')}`,
      report.decisions.map((decision) => parseProse(`${decision.key}: ${decision.text}`)),
    ),
    ...listAttentionBlocks(
      `Left out until you decide: ${formatCount(report.undecidedDependencies.length, 'dependency', 'dependencies')}`,
      report.undecidedDependencies.flatMap(listUndecidedLines),
    ),
    ...listAttentionBlocks(
      `Not imported: ${
        formatCount(report.otherCrates.length, 'further crate', 'further crates')
      }, each a package of its own`,
      report.otherCrates.map((crate) => `${toShortLine(crate.crateName)} in ${toShortLine(crate.path) || '.'}`),
    ),
    ...listAttentionBlocks(
      'Without a counterpart in rattlebell.json',
      report.withoutCounterpart.map((entry) => `${entry.file}: ${toShortLine(entry.key)} = ${entry.value}`),
    ),
    ...listAttentionBlocks(
      'Not read, since only the other tool evaluates it',
      report.unreadParts.map((part) =>
      {
        const placeText = `${part.file}:${part.line}`;

        return part.key === null ? placeText : `${placeText} ${toShortLine(part.key)}`;
      }),
    ),
    ...listAttentionBlocks(
      'The registry did not answer every request',
      report.lookupError === null ? [] : [report.lookupError.message],
    ),
  ];
};
