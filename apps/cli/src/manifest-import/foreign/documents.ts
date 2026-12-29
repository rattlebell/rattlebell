import type { BellResult } from '@rattlebell/contract/errors';

import { getFileName } from '@rattlebell/contract/file-name';
import { z } from 'zod';

import type { JsonFileSchema } from '../../resolve/json-text.ts';
import type { ForeignFile, ForeignFiles } from './package.ts';

import { parseJsonText, parseJsonValue } from '../../resolve/json-text.ts';
import { parseTomlText } from '../../resolve/toml-text.ts';
import { refuseForeignManifest } from './package.ts';

export type ForeignDocument<TValue> = {
  file: ForeignFile;
  // As the file holds it, with the keys the schema leaves out.
  input: unknown;
  value: TValue;
};

export const findForeignFile = (files: ForeignFiles, fileName: string): ForeignFile | null =>
{
  return files.find((file) => getFileName(file.path) === fileName) ?? null;
};

const parseDocumentText = (file: ForeignFile): BellResult<unknown> =>
{
  const outcome = file.path.endsWith('.json') ? parseJsonText(file.text) : parseTomlText(file.text);

  if (outcome.kind === 'json' || outcome.kind === 'toml')
  {
    return { success: true, value: outcome.value };
  }

  const formatName = outcome.kind === 'not-json' ? 'JSON' : 'TOML';

  return refuseForeignManifest({
    file: file.path,
    problem: `it is not valid ${formatName}: ${outcome.syntaxError}`,
    fix: `Repair the syntax of ${file.path}, then run the command again.`,
  });
};

// An empty text states nothing.
export const optionalTextSchema = z.string().optional().transform((text) => text || null);

// Any keys the schema of the caller names, of a document or of the arguments of a call.
export const parseForeignValue = <TValue>(params: {
  file: ForeignFile;
  input: unknown;
  schema: JsonFileSchema<TValue>;
}): BellResult<TValue> =>
{
  const outcome = parseJsonValue(params.input, params.schema);

  if (outcome.kind === 'invalid')
  {
    return refuseForeignManifest({
      file: params.file.path,
      problem: `it holds a value of the wrong type: ${outcome.issueList}`,
      fix: `Correct the value in ${params.file.path}, then run the command again.`,
    });
  }

  return { success: true, value: outcome.value };
};

const parseDocumentInput = <TValue>(params: {
  file: ForeignFile;
  input: unknown;
  schema: JsonFileSchema<TValue>;
}): BellResult<ForeignDocument<TValue>> =>
{
  const parsed = parseForeignValue(params);

  if (!parsed.success)
  {
    return parsed;
  }

  return { success: true, value: { file: params.file, input: params.input, value: parsed.value } };
};

export const parseForeignDocument = <TValue>(
  file: ForeignFile,
  schema: JsonFileSchema<TValue>,
): BellResult<ForeignDocument<TValue>> =>
{
  const document = parseDocumentText(file);

  if (!document.success)
  {
    return document;
  }

  return parseDocumentInput({ file: file, input: document.value, schema: schema });
};

// The document of an empty file where no such file is among them.
export const parseCompanionDocument = <TValue>(params: {
  files: ForeignFiles;
  fileName: string;
  schema: JsonFileSchema<TValue>;
}): BellResult<ForeignDocument<TValue>> =>
{
  const file = findForeignFile(params.files, params.fileName);

  if (file === null)
  {
    const emptyFile = { path: params.fileName, text: '', currentFolderPath: '' };

    return parseDocumentInput({ file: emptyFile, input: {}, schema: params.schema });
  }

  return parseForeignDocument(file, params.schema);
};
