import type { z } from 'zod';

import type {
  BuiltContractsDocument,
  OfferedFunction,
  OfferedType,
  TypeUse,
} from '@rattlebell/contract/contracts-document';

import { builtContractsDocumentSchema, typeUseSchema } from '@rattlebell/contract/contracts-document';
import { specCompiler } from '@rattlebell/contract/package-document.fixtures';

import type { FunctionPartKind, PartChange, TypePartKind } from './contract-change.ts';

type DocumentInput = z.input<typeof builtContractsDocumentSchema>;

type FunctionInput = DocumentInput['functions'][number];

export type SpecFunctionFields = Partial<FunctionInput>;

type TypeInput = DocumentInput['types'][number];

type FieldInput = Extract<TypeInput, { kind: 'struct'; }>['fields'][number];

const specPlace = { path: 'src/lib.rt', line: 1, column: 1 };

export const buildSpecContracts = (offered: Partial<DocumentInput>): BuiltContractsDocument =>
{
  return builtContractsDocumentSchema.parse({
    formatVersion: 1,
    name: 'acme__shapes',
    version: '1.0.0',
    compiler: specCompiler,
    functions: [],
    types: [],
    ...offered,
  });
};

// Complete, confined, without a clause, a mark, or a parameter.
export const buildSpecFunction = (path: string, fields: SpecFunctionFields = {}): OfferedFunction =>
{
  const name = path.split('::').at(-1) ?? path;
  const [offered] = buildSpecContracts({
    functions: [{
      path: path,
      compilerPath: path,
      name: name,
      owner: null,
      place: specPlace,
      docComment: null,
      signature: `pub fn ${name}()`,
      generics: [],
      bounds: [],
      parameters: [],
      resultType: { written: null, resolved: '()' },
      clauses: [],
      isComplete: true,
      isTotal: false,
      isPanicFree: false,
      isUnconfined: false,
      isAssumed: false,
      ...fields,
    }],
  }).functions;

  if (offered === undefined)
  {
    throw new Error(`The document lost the function ${path}.`);
  }

  return offered;
};

export const buildSpecClause = (
  keyword: string,
  text: string,
  fields: Partial<FunctionInput['clauses'][number]> = {},
): FunctionInput['clauses'][number] =>
{
  return { keyword: keyword, name: null, text: text, isAboutRawMemory: false, place: specPlace, ...fields };
};

export const buildSpecField = (name: string, written: string, resolved = written): FieldInput =>
{
  return { name: name, type: { written: written, resolved: resolved } };
};

export const buildSpecTypeUse = (written: string | null, resolved: string): TypeUse =>
{
  return typeUseSchema.parse({ written: written, resolved: resolved });
};

const buildSpecType = (input: TypeInput): OfferedType =>
{
  const [offered] = buildSpecContracts({ types: [input] }).types;

  if (offered === undefined)
  {
    throw new Error(`The document lost the type ${input.path}.`);
  }

  return offered;
};

const specTypeFields = {
  path: 'acme__shapes::Shape',
  place: specPlace,
  docComment: null,
  generics: [],
  ghostFields: [],
  model: null,
};

// Without a field, so that a caller can build it.
export const buildSpecStruct = (fields: Partial<Extract<TypeInput, { kind: 'struct'; }>> = {}): OfferedType =>
{
  return buildSpecType({ ...specTypeFields, kind: 'struct', fields: [], hasPrivateFields: false, ...fields });
};

export const buildSpecEnum = (fields: Partial<Extract<TypeInput, { kind: 'enum'; }>> = {}): OfferedType =>
{
  return buildSpecType({ ...specTypeFields, kind: 'enum', variants: [], ...fields });
};

// What happened to the texts of the part, as `+ after`, `- before`, or `before ⇒ after`.
export const formatSpecPartChange = (detail: PartChange<FunctionPartKind | TypePartKind>): string =>
{
  switch (detail.kind)
  {
    case 'part-added':
      return `+ ${detail.after}`;
    case 'part-removed':
      return `- ${detail.before}`;
    case 'part-changed':
      return `${detail.before} ⇒ ${detail.after}`;
  }
};
