import type { PackageName } from '@rattlebell/contract/names';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';
import type { SourceLint } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';
import type { RichText } from '../output/blocks.ts';

import { join } from 'node:path';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../lib/format-count.ts';
import { buildAside, buildStatus, parseAsideProse } from '../output/blocks.ts';
import { getFindingsExitStatus, listFindingBlocks } from '../output/finding-blocks.ts';
import { formatSourceMessage, formatSourcePlace } from '../resolve/answer-text.ts';
import { buildProjectSourcesTexts, buildUnansweredRunError } from '../toolchain/project-build.ts';
import { runInKeptProofFolder } from '../toolchain/project-run.ts';

export type LintResult = {
  projectName: PackageName;
  // Absolute; the place of a lint is relative to it.
  projectFolder: string;
  // Those of the contracts first.
  lints: SourceLint[];
};

type LintGroupName = 'contract' | 'denied' | 'code';

type LintGroup = {
  // broken ends the command with 2 and annotates as an error, attention ends it with 3 and annotates as a warning.
  state: 'broken' | 'attention';
  title: string;
  note: string | null;
};

// In the order the groups are shown.
const lintGroups: Record<LintGroupName, LintGroup> = {
  contract: {
    state: 'broken',
    title: 'Contracts that say less than they seem to',
    note:
      'Where one is meant so, `#[allow(NAME, reason = "WHY")]` on its function silences the lint, but not without a reason',
  },
  denied: { state: 'broken', title: 'Denied by the project', note: null },
  code: { state: 'attention', title: 'Code', note: null },
};

const getLintGroupName = (lint: SourceLint): LintGroupName =>
{
  if (lint.subject === 'contract')
  {
    return 'contract';
  }

  return lint.level === 'error' ? 'denied' : 'code';
};

type GroupedLints = {
  group: LintGroup;
  lints: SourceLint[];
};

const groupLints = (lints: SourceLint[]): GroupedLints[] =>
{
  return Object.entries(lintGroups).map(([name, group]) =>
  {
    return { group: group, lints: lints.filter((lint) => getLintGroupName(lint) === name) };
  });
};

const listLintLines = (lint: SourceLint): RichText[] =>
{
  const placeText = lint.place === null ? '' : `${formatSourcePlace(lint.place)} `;
  const line = `${placeText}${lint.name}: ${formatSourceMessage(lint.message)}`;

  return lint.suggestion === null
    ? [line]
    : [line, buildAside(`Suggestion: ${formatSourceMessage(lint.suggestion)}`)];
};

const buildLintAnnotation = (params: {
  lint: SourceLint;
  level: WorkflowAnnotation['level'];
  projectFolderPath: string;
}): WorkflowAnnotation =>
{
  const { message, name, place, suggestion } = params.lint;
  const annotation: WorkflowAnnotation = {
    level: params.level,
    title: name,
    message: suggestion === null ? message : `${message}\n${suggestion}`,
  };

  if (place !== null)
  {
    annotation.place = {
      filePath: join(params.projectFolderPath, place.path),
      line: place.line,
      column: place.column,
    };
  }

  return annotation;
};

export const lintCommand: Command<'lint', LintResult> = {
  run: async (_, context) =>
  {
    return runInKeptProofFolder({
      context: context,
      name: 'lint',
      run: async (opened, proofRun) =>
      {
        context.report({ kind: 'activity', label: 'Reading the lints of the project', progress: null });

        const outcome = await opened.proofSystem.lintProject(proofRun);

        if (!outcome.success)
        {
          return outcome;
        }

        if (outcome.value.kind !== 'linted')
        {
          return {
            success: false,
            error: buildUnansweredRunError(outcome.value, buildProjectSourcesTexts('bell lint')),
          };
        }

        return {
          success: true,
          value: {
            projectName: opened.project.manifest.name,
            projectFolder: opened.project.folderPath,
            lints: outcome.value.lints,
          },
        };
      },
    });
  },
  blocks: (result) =>
  {
    if (result.lints.length === 0)
    {
      return [buildStatus({ state: 'done', title: `No lint in ${formatPackageDisplayName(result.projectName)}` })];
    }

    return groupLints(result.lints).flatMap(({ group, lints }) =>
    {
      return listFindingBlocks({
        state: group.state,
        items: lints,
        formatTitle: (count) => `${group.title}: ${formatCount(count, 'lint', 'lints')}`,
        buildLines: listLintLines,
        note: group.note === null ? null : parseAsideProse(group.note),
      });
    });
  },
  exitStatus: (result) =>
  {
    return getFindingsExitStatus(result.lints.map((lint) => lintGroups[getLintGroupName(lint)].state));
  },
  annotations: (result) =>
  {
    return groupLints(result.lints).flatMap(({ group, lints }) =>
    {
      return lints.map((lint) =>
      {
        return buildLintAnnotation({
          lint: lint,
          level: group.state === 'broken' ? 'error' : 'warning',
          projectFolderPath: result.projectFolder,
        });
      });
    });
  },
};
