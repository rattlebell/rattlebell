import type { z } from 'zod';

import type { BuiltContractsDocument, OfferedFunction, OfferedType, TypeUse } from './contracts-document.ts';

import {
  builtContractsDocumentSchema,
  offeredFunctionSchema,
  offeredTypeSchema,
  typeUseSchema,
} from './contracts-document.ts';
import { specCompiler } from './package-document.fixtures.ts';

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

  return offeredFunctionSchema.parse({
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
  });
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
  return offeredTypeSchema.parse({
    ...specTypeFields,
    kind: 'struct',
    fields: [],
    hasPrivateFields: false,
    ...fields,
  });
};

export const buildSpecEnum = (fields: Partial<Extract<TypeInput, { kind: 'enum'; }>> = {}): OfferedType =>
{
  return offeredTypeSchema.parse({ ...specTypeFields, kind: 'enum', variants: [], ...fields });
};
