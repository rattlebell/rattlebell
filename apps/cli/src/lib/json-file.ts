import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { JsonTextOutcomeNotJson } from '../resolve/json-text.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

import { parseJsonText } from '../resolve/json-text.ts';
import { attemptFileSystemCall, getSystemErrorCode, replaceFileWhole } from './file-system.ts';

// The part of a zod issue a message names, so the CLI reads the issues of a contract schema without depending on zod.
type SchemaIssue = {
  path: PropertyKey[];
  message: string;
  // Only an issue of unknown keys carries them.
  keys?: string[];
};

type SchemaParseResult<TValue> =
  | { success: true; data: TValue; }
  | { success: false; error: { issues: SchemaIssue[]; }; };

// A schema of the contract, by the one method this module calls.
type JsonFileSchema<TValue> = {
  safeParse: (value: unknown) => SchemaParseResult<TValue>;
};

type JsonFileOutcomeAbsent = {
  kind: 'absent';
};

type JsonFileOutcomeUnreadable = {
  kind: 'unreadable';
  systemCode: string;
};

type JsonFileOutcomeInvalid = {
  kind: 'invalid';
  // Each issue of the schema with its key, joined by semicolons.
  issueList: string;
};

type JsonFileOutcomeParsed<TValue> = {
  kind: 'parsed';
  value: TValue;
};

export type JsonFileOutcome<TValue> =
  | JsonFileOutcomeAbsent
  | JsonFileOutcomeUnreadable
  | JsonTextOutcomeNotJson
  | JsonFileOutcomeInvalid
  | JsonFileOutcomeParsed<TValue>;

type FileText =
  | JsonFileOutcomeAbsent
  | JsonFileOutcomeUnreadable
  | { kind: 'text'; text: string; };

// A missing folder on the way to the file reads as a missing file, as does a file where a folder should be.
const ABSENT_SYSTEM_CODES = ['ENOENT', 'ENOTDIR'];

const loadFileText = async (filePath: string): Promise<FileText> =>
{
  try
  {
    return { kind: 'text', text: await readFile(filePath, 'utf8') };
  }
  catch (error)
  {
    const systemCode = getSystemErrorCode(error);

    if (ABSENT_SYSTEM_CODES.includes(systemCode))
    {
      return { kind: 'absent' };
    }

    return { kind: 'unreadable', systemCode: systemCode };
  }
};

const formatIssueKeyPath = (keys: PropertyKey[]): string =>
{
  if (keys.length === 0)
  {
    return '(root)';
  }

  return keys.map(String).join('.');
};

const formatSchemaIssues = (issues: SchemaIssue[]): string =>
{
  const lines = issues.flatMap((issue) =>
  {
    if (issue.keys === undefined)
    {
      return [`${formatIssueKeyPath(issue.path)}: ${issue.message}`];
    }

    return issue.keys.map((key) => `${formatIssueKeyPath([...issue.path, key])}: unknown key`);
  });

  return lines.join('; ');
};

export const loadJsonFile = async <TValue>(params: {
  filePath: string;
  schema: JsonFileSchema<TValue>;
}): Promise<JsonFileOutcome<TValue>> =>
{
  const fileText = await loadFileText(params.filePath);

  if (fileText.kind !== 'text')
  {
    return fileText;
  }

  const json = parseJsonText(fileText.text);

  if (json.kind === 'not-json')
  {
    return json;
  }

  const parsed = params.schema.safeParse(json.value);

  if (!parsed.success)
  {
    return { kind: 'invalid', issueList: formatSchemaIssues(parsed.error.issues) };
  }

  return { kind: 'parsed', value: parsed.data };
};

// By code unit, so every machine writes the same bytes.
export const sortKeysByCodeUnit = <TValue>(record: Record<string, TValue>): Record<string, TValue> =>
{
  const entries = Object.entries(record).toSorted(([leftKey], [rightKey]) => compareCodeUnits(leftKey, rightKey));

  return Object.fromEntries(entries);
};

// Two spaces of indent and a final newline; the file is replaced whole, so a crash never leaves half of it.
export const saveJsonFile = async (params: {
  filePath: string;
  value: unknown;
  // The mode the file has from its creation; 0o666 is the default of node.
  fileMode?: number;
}): Promise<BellResult<null>> =>
{
  const replacement: Parameters<typeof replaceFileWhole>[0] = {
    filePath: params.filePath,
    content: `${JSON.stringify(params.value, null, 2)}\n`,
  };

  if (params.fileMode !== undefined)
  {
    replacement.fileMode = params.fileMode;
  }

  return replaceFileWhole(replacement);
};

// The folder of the file is created for its owner alone, so a file of bell inside it is read by nobody else.
export const saveJsonFileInPrivateFolder = async (params: {
  filePath: string;
  value: unknown;
  fileMode?: number;
}): Promise<BellResult<null>> =>
{
  const folderPath = dirname(params.filePath);
  const created = await attemptFileSystemCall({
    action: 'create the folder',
    path: folderPath,
    call: () =>
    {
      return mkdir(folderPath, { recursive: true, mode: 0o700 });
    },
  });

  if (!created.success)
  {
    return created;
  }

  return saveJsonFile(params);
};
