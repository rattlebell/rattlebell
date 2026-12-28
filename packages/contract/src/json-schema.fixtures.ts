import type { Diagnostic, JSONSchema, LanguageService } from 'vscode-json-languageservice';

import { getLanguageService, TextDocument } from 'vscode-json-languageservice';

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
