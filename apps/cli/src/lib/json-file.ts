import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { JsonFileSchema, JsonTextOutcomeNotJson, JsonValueOutcome } from '../resolve/json-text.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findRepeatedJsonKey, stripByteOrderMark } from '@rattlebell/contract/project-json';

import { parseJsonText, parseJsonValue } from '../resolve/json-text.ts';
import {
  ABSENT_SYSTEM_CODES,
  createFileWhole,
  createFolder,
  getSystemErrorCode,
  replaceFileWhole,
} from './file-system.ts';

type JsonFileOutcomeAbsent = {
  kind: 'absent';
};

type JsonFileOutcomeUnreadable = {
  kind: 'unreadable';
  systemCode: string;
};

// Of a file that stands, whatever it holds.
export type FoundJsonFileOutcome<TValue> =
  | JsonFileOutcomeUnreadable
  | JsonTextOutcomeNotJson
  | JsonValueOutcome<TValue>;

export type JsonFileOutcome<TValue> = JsonFileOutcomeAbsent | FoundJsonFileOutcome<TValue>;

export const buildUnreadableFileError = (params: {
  filePath: string;
  systemCode: string;
  // What the message calls the file, such as "its record of kept programs".
  fileText: string;
  // The clause the fix starts with, such as "Delete the file".
  remedyText: string;
}): BellError =>
{
  return {
    code: 'file-system-failed',
    message:
      `rattlebell could not read ${params.fileText} ${params.filePath}: the file system answered ${params.systemCode}.`,
    fix: `${params.remedyText}, then run the same command again.`,
  };
};

type FileText =
  | JsonFileOutcomeAbsent
  | JsonFileOutcomeUnreadable
  | { kind: 'text'; text: string; };

export const loadFileText = async (filePath: string): Promise<FileText> =>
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

// Local inputs, including program exports, have to name each key once. Older published versions stay readable.
type JsonFileKind = 'project' | 'other';

export const parseJsonFileText = <TValue>(
  text: string,
  schema: JsonFileSchema<TValue>,
  kind: JsonFileKind = 'other',
): JsonTextOutcomeNotJson | JsonValueOutcome<TValue> =>
{
  const source = kind === 'project' ? stripByteOrderMark(text) : text;
  const json = parseJsonText(source);

  if (json.kind === 'not-json')
  {
    return json;
  }

  const repeated = kind === 'project' ? findRepeatedJsonKey(source) : null;

  // No pin or format can be inferred from a file with ambiguous keys.
  return repeated === null
    ? parseJsonValue(json.value, schema)
    : { kind: 'invalid', issueList: repeated, json: undefined };
};

export const loadJsonFile = async <TValue>(params: {
  filePath: string;
  schema: JsonFileSchema<TValue>;
  kind?: JsonFileKind;
}): Promise<JsonFileOutcome<TValue>> =>
{
  const fileText = await loadFileText(params.filePath);

  return fileText.kind === 'text' ? parseJsonFileText(fileText.text, params.schema, params.kind) : fileText;
};

// By code unit, so every machine writes the same bytes.
export const sortKeysByCodeUnit = <TValue>(record: Record<string, TValue>): Record<string, TValue> =>
{
  const entries = Object.entries(record).toSorted(([leftKey], [rightKey]) => compareCodeUnits(leftKey, rightKey));

  return Object.fromEntries(entries);
};

const formatJsonDocument = (value: unknown): string =>
{
  return `${JSON.stringify(value, null, 2)}\n`;
};

// A file that stands at the path stays as it is.
export const createJsonFile = async (params: {
  filePath: string;
  value: unknown;
}): Promise<BellResult<'created' | 'exists'>> =>
{
  return createFileWhole({ filePath: params.filePath, content: formatJsonDocument(params.value) });
};

// The file is replaced whole, so a crash never leaves half of it.
export const saveJsonFile = async (params: {
  filePath: string;
  value: unknown;
  // The mode the file has from its creation; 0o666 is the default of node.
  fileMode?: number;
}): Promise<BellResult<null>> =>
{
  const replacement: Parameters<typeof replaceFileWhole>[0] = {
    filePath: params.filePath,
    content: formatJsonDocument(params.value),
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
  const created = await createFolder({ folderPath: dirname(params.filePath), mode: 0o700 });

  if (!created.success)
  {
    return created;
  }

  return saveJsonFile(params);
};
