import type { BellResult } from '@rattlebell/contract/errors';

import { cutText } from '@rattlebell/contract/reported-text';

import type { JsonFileSchema } from '../resolve/json-text.ts';
import type { ForeignFile, ForeignFiles } from './foreign-package.ts';

import { quoteForeignText } from '../resolve/foreign-text.ts';
import { parseJsonText, parseJsonValue } from '../resolve/json-text.ts';
import { parseTomlText } from '../resolve/toml-text.ts';
import { buildInvalidForeignManifestError } from './foreign-package.ts';

const QUOTED_TEXT_MAX_LENGTH = 120;

export type ForeignDocument<TValue> = {
  file: ForeignFile;
  // As the file holds it, with the keys the schema leaves out.
  input: unknown;
  value: TValue;
};

export const quoteCutForeignText = (text: string): string =>
{
  return quoteForeignText(cutText(text, QUOTED_TEXT_MAX_LENGTH));
};

export const getForeignFileName = (file: ForeignFile): string =>
{
  return file.path.slice(file.path.lastIndexOf('/') + 1);
};

export const findForeignFile = (files: ForeignFiles, fileName: string): ForeignFile | null =>
{
  return files.find((file) => getForeignFileName(file) === fileName) ?? null;
};

const parseDocumentText = (file: ForeignFile): BellResult<unknown> =>
{
  const outcome = file.path.endsWith('.json') ? parseJsonText(file.text) : parseTomlText(file.text);

  if (outcome.kind === 'json' || outcome.kind === 'toml')
  {
    return { success: true, value: outcome.value };
  }

  const formatName = outcome.kind === 'not-json' ? 'JSON' : 'TOML';

  return {
    success: false,
    error: buildInvalidForeignManifestError({
      file: file.path,
      problem: `it is not valid ${formatName}: ${outcome.syntaxError}`,
      fix: `Repair the syntax of ${file.path}, then run the command again.`,
    }),
  };
};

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
    return {
      success: false,
      error: buildInvalidForeignManifestError({
        file: params.file.path,
        problem: `it holds a value of the wrong type: ${outcome.issueList}`,
        fix: `Correct the value in ${params.file.path}, then run the command again.`,
      }),
    };
  }

  return { success: true, value: outcome.value };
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

  const parsed = parseForeignValue({ file: file, input: document.value, schema: schema });

  if (!parsed.success)
  {
    return parsed;
  }

  return { success: true, value: { file: file, input: document.value, value: parsed.value } };
};

// null where no such file is among them.
export const parseCompanionDocument = <TValue>(params: {
  files: ForeignFiles;
  fileName: string;
  schema: JsonFileSchema<TValue>;
}): BellResult<ForeignDocument<TValue> | null> =>
{
  const file = findForeignFile(params.files, params.fileName);

  return file === null ? { success: true, value: null } : parseForeignDocument(file, params.schema);
};
