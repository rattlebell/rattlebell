import type { Diagnostic, JSONSchema, LanguageService } from 'vscode-json-languageservice';

import { getLanguageService, TextDocument } from 'vscode-json-languageservice';
import { z } from 'zod';

type JsonSchemaService = {
  languageService: LanguageService;
  openDocument: (text: string) => TextDocument;
  // What the schema refuses of a value; empty for a value it takes.
  findMarks: (value: unknown) => Promise<Diagnostic[]>;
};

// The validation and the completion of VS Code itself, for documents of one schema.
export const createJsonSchemaService = (schema: JSONSchema): JsonSchemaService =>
{
  const languageService = getLanguageService({});

  languageService.configure({ schemas: [{ uri: 'file:///schema.json', fileMatch: ['*'], schema: schema }] });

  const openDocument = (text: string): TextDocument =>
  {
    return TextDocument.create('file:///document.json', 'json', 0, text);
  };

  const findMarks = async (value: unknown): Promise<Diagnostic[]> =>
  {
    const document = openDocument(JSON.stringify(value));

    return languageService.doValidation(document, languageService.parseJSONDocument(document));
  };

  return { languageService: languageService, openDocument: openDocument, findMarks: findMarks };
};

export type SchemaVerdict = {
  isTakenByBell: boolean;
  isTakenByEditor: boolean;
};

type SchemaEditor = JsonSchemaService & {
  jsonSchemaText: string;
  judgeValue: (value: unknown) => Promise<SchemaVerdict>;
};

// An editor that knows what a schema of bell takes by its JSON Schema alone.
export const createSchemaEditor = (schema: z.ZodType): SchemaEditor =>
{
  const jsonSchemaText = `${JSON.stringify(z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }), null, 2)}\n`;
  // JSON.parse returns any; the text is a JSON Schema of draft 7, which the language service takes.
  const service = createJsonSchemaService(JSON.parse(jsonSchemaText) as JSONSchema);

  const judgeValue = async (value: unknown): Promise<SchemaVerdict> =>
  {
    const marks = await service.findMarks(value);

    return { isTakenByBell: schema.safeParse(value).success, isTakenByEditor: marks.length === 0 };
  };

  return { ...service, jsonSchemaText: jsonSchemaText, judgeValue: judgeValue };
};

// The values one rule of a schema takes and refuses, and the document each of them stands in.
export type SchemaRuleCase = {
  rule: string;
  accepted: unknown[];
  refused: unknown[];
  build: (value: unknown) => unknown;
};

type SchemaRuleVerdict = {
  rule: string;
  value: unknown;
  isTaken: boolean;
  document: unknown;
};

export const listRuleVerdicts = (ruleCases: SchemaRuleCase[]): SchemaRuleVerdict[] =>
{
  return ruleCases.flatMap((ruleCase) =>
  {
    return [
      ...ruleCase.accepted.map((value) => ({ value: value, isTaken: true })),
      ...ruleCase.refused.map((value) => ({ value: value, isTaken: false })),
    ].map((verdict) => ({ ...verdict, rule: ruleCase.rule, document: ruleCase.build(verdict.value) }));
  });
};
