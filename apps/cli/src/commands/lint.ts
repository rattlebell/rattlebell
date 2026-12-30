import type { LintGroupName, LintResult, SourceLint } from '@rattlebell/contract/lint-command';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import type { Command } from '../command.ts';
import type { RichText } from '../output/blocks.ts';
import type { FindingGroup, GroupedFindings } from '../output/finding-blocks.ts';

import { join, resolve } from 'node:path';

import { toOneLine } from '@rattlebell/contract/foreign-text';
import { getLintExitStatus, getLintGroupName } from '@rattlebell/contract/lint-command';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { refuseArguments } from '../command.ts';
import { formatCount } from '../lib/format-count.ts';
import { saveNewFile } from '../lib/new-file.ts';
import { buildAside, buildNote, buildStatus } from '../output/blocks.ts';
import { groupFindings, listGroupedFindingBlocks } from '../output/finding-blocks.ts';
import { formatLintSarif } from '../output/lint-sarif.ts';
import { formatSourceMessage, formatSourcePlace } from '../resolve/answer-text.ts';
import { buildProjectSourcesTexts, buildUnansweredRunError } from '../toolchain/project-build.ts';
import { openProofRun, runProjectCommand } from '../toolchain/project-run.ts';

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
    const { sarif, overwrite } = input.options;

    if (sarif === '')
    {
      return refuseArguments('lint', '--sarif needs the path of a file.');
    }

    if (overwrite && sarif === null)
    {
      return refuseArguments('lint', 'Only --sarif writes a file, so --overwrite needs --sarif.');
    }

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
              localProject: opened.project,
              project: opened.run.project,
            }),
          };
        }

        const result: LintResult = {
          projectName: opened.project.manifest.name,
          projectFolder: opened.project.folderPath,
          lints: outcome.value.lints,
          ...(input.options['allow-code-warnings'] ? { allowCodeWarnings: true } : {}),
        };

        if (sarif === null)
        {
          return { success: true, value: result };
        }

        const filePath = resolve(context.cwd, sarif);
        const saved = await saveNewFile({
          filePath: filePath,
          createParent: true,
          content: formatLintSarif(result.lints, context.bellVersion),
          isReplacing: overwrite,
          exists: {
            code: 'lint-report-exists',
            commandText: 'bell lint',
            fix: `Choose a different path for --sarif or add --overwrite to replace ${filePath}.`,
          },
        });

        return saved.success ? { success: true, value: { ...result, sarifFile: filePath } } : saved;
      },
    });
  },
  blocks: (result) =>
  {
    const blocks = result.lints.length === 0
      ? [buildStatus({ state: 'done', title: `No lint in ${formatPackageDisplayName(result.projectName)}` })]
      : listGroupedFindingBlocks({
        groupedFindings: groupLints(result.lints),
        formatItemCount: (lints) => formatCount(lints.length, 'lint', 'lints'),
        buildLines: listLintLines,
      });

    return result.sarifFile === undefined
      ? blocks
      : [...blocks, buildNote(`Wrote the SARIF report to ${toOneLine(result.sarifFile)}`)];
  },
  exitStatus: getLintExitStatus,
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
