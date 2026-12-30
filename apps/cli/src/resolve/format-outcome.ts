import type { FormatResultProject as ReadFormatProject } from '@rattlebell/contract/format-command';
import type { SourceFile } from '@rattlebell/proof-system/package/sources';
import type { FormatAnswer } from '@rattlebell/proof-system/proof-system';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

// A reader also takes results from before bell gave the folder. The CLI always writes it.
export type FormatResultProject = ReadFormatProject & { projectFolder: string; };

type Failure = FormatResultProject['failed'][number];
type UnformattedFileRejected = Extract<Failure, { kind: 'rejected'; }>;
type UnformattedFileChanged = Extract<Failure, { kind: 'changed-meanwhile'; }>;

// A file whose layout differs from the one of the formatter.
export type FileChange = SourceFile & {
  formattedContent: Uint8Array;
};

// What came of a change on disk: this run wrote it, the file held the formatted text already, or it held another text than
// the one the formatter got, or was gone.
export type FileWrite = {
  path: string;
  outcome: 'written' | 'formatted-meanwhile' | 'changed-meanwhile';
};

type JoinedFormatAnswers = {
  changes: FileChange[];
  rejected: UnformattedFileRejected[];
  skipped: FormatResultProject['skipped'];
};

export const isSameContent = (left: Uint8Array, right: Uint8Array): boolean =>
{
  return Buffer.compare(left, right) === 0;
};

// The answers stand in the order of the files.
export const joinFormatAnswers = (files: SourceFile[], answers: FormatAnswer[]): JoinedFormatAnswers =>
{
  const joined: JoinedFormatAnswers = { changes: [], rejected: [], skipped: [] };

  if (answers.length !== files.length)
  {
    throw new Error(`The formatter gave ${answers.length} answers for ${files.length} files.`);
  }

  for (const [index, answer] of answers.entries())
  {
    const file = files[index];

    if (file === undefined)
    {
      continue;
    }

    switch (answer.kind)
    {
      case 'formatted':
        if (!isSameContent(file.content, answer.content))
        {
          joined.changes.push({ ...file, formattedContent: answer.content });
        }

        break;
      case 'rejected':
        joined.rejected.push({ kind: 'rejected', path: file.path, message: answer.message, place: answer.place });
        break;
      case 'unsupported':
        joined.skipped.push({ path: file.path, message: answer.message });
        break;
    }
  }

  return joined;
};

// Count lines in the input without building a diff. For an insertion past a final newline, link the last existing line.
const findFirstDifference = (change: FileChange): { path: string; line: number; } =>
{
  const { content, formattedContent } = change;
  const length = Math.min(content.length, formattedContent.length);
  let line = 1;

  for (let i = 0; i < length && content[i] === formattedContent[i]; i += 1)
  {
    if (content[i] === 0x0a && i + 1 < content.length)
    {
      line += 1;
    }
  }

  return { path: change.path, line: line };
};

export const buildProjectFormatResult = (params: {
  projectFolder: string;
  isCheck: boolean;
  hasProofKit: boolean;
  fileCount: number;
  joined: JoinedFormatAnswers;
  // One for each change; empty with --check, which writes none.
  writes: FileWrite[];
}): FormatResultProject =>
{
  const unwrittenPaths = new Set(
    params.writes.filter((write) => write.outcome !== 'written').map((write) => write.path),
  );
  const changes = params.joined.changes.filter((change) => !unwrittenPaths.has(change.path));
  const changedMeanwhile = params.writes.flatMap((write): UnformattedFileChanged[] =>
  {
    return write.outcome === 'changed-meanwhile' ? [{ kind: write.outcome, path: write.path }] : [];
  });

  return {
    source: 'project',
    projectFolder: params.projectFolder,
    isCheck: params.isCheck,
    fileCount: params.fileCount,
    changed: changes.map((change) => change.path),
    ...(params.isCheck ? { firstDifferences: changes.map(findFirstDifference) } : {}),
    failed: [...params.joined.rejected, ...changedMeanwhile]
      .toSorted((left, right) => compareCodeUnits(left.path, right.path)),
    skipped: params.joined.skipped,
    hasProofKit: params.hasProofKit,
  };
};
