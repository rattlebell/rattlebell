import type { PackageName } from '@rattlebell/contract/names';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';
import type { SourceLint } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';
import type { RichText } from '../output/blocks.ts';
import type { FindingGroup, GroupedFindings } from '../output/finding-blocks.ts';

import { join } from 'node:path';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../lib/format-count.ts';
import { buildAside, buildStatus } from '../output/blocks.ts';
import { getGroupedFindingsExitStatus, groupFindings, listGroupedFindingBlocks } from '../output/finding-blocks.ts';
import { formatSourceMessage, formatSourcePlace } from '../resolve/answer-text.ts';
import { buildProjectSourcesTexts, buildUnansweredRunError } from '../toolchain/project-build.ts';
import { openProofRun, runProjectCommand } from '../toolchain/project-run.ts';

export type LintResult = {
  projectName: PackageName;
  // Absolute; the place of a lint is relative to it.
  projectFolder: string;
  // Those of the contracts first.
  lints: SourceLint[];
  // Only for a call that accepts warnings on code.
  allowCodeWarnings?: true;
};

type LintGroupName = 'contract' | 'denied' | 'code';

// In the order the groups are shown.
const lintGroups: Record<LintGroupName, FindingGroup> = {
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

const groupLints = (lints: SourceLint[]): GroupedFindings<SourceLint>[] =>
{
  return groupFindings({ groups: lintGroups, items: lints, getGroupName: getLintGroupName });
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
  run: async (input, context) =>
  {
    return runProjectCommand({
      context: context,
      commandText: 'bell lint',
      workFolderName: 'lint',
      open: openProofRun,
      run: async (opened, workFolderPath) =>
      {
        context.report({ kind: 'activity', label: 'Reading the lints of the project', progress: null });

        const outcome = await opened.proofSystem.lintProject({
          ...opened.run,
          workFolderPath: workFolderPath,
          timeoutSeconds: null,
        });

        if (!outcome.success)
        {
          return outcome;
        }

        if (outcome.value.kind !== 'linted')
        {
          return {
            success: false,
            error: buildUnansweredRunError(outcome.value, {
              ...buildProjectSourcesTexts('bell lint'),
              project: opened.run.project,
            }),
          };
        }

        return {
          success: true,
          value: {
            projectName: opened.project.manifest.name,
            projectFolder: opened.project.folderPath,
            lints: outcome.value.lints,
            ...(input.options['allow-code-warnings'] ? { allowCodeWarnings: true } : {}),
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

    return listGroupedFindingBlocks({
      groupedFindings: groupLints(result.lints),
      formatItemCount: (lints) => formatCount(lints.length, 'lint', 'lints'),
      buildLines: listLintLines,
    });
  },
  exitStatus: (result) =>
  {
    const status = getGroupedFindingsExitStatus(groupLints(result.lints));

    return status === 3 && result.allowCodeWarnings === true ? 0 : status;
  },
  annotations: (result) =>
  {
    return groupLints(result.lints).flatMap(({ group, items }) =>
    {
      return items.map((lint) =>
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
