import type { Diagnostic, JSONSchema } from 'vscode-json-languageservice';

import { describe, expect, it } from 'vitest';
import { getLanguageService, TextDocument } from 'vscode-json-languageservice';
import { z } from 'zod';

import { MANIFEST_DESCRIPTION_MAX_LENGTH, MINIMUM_RELEASE_AGE_MAX_HOURS } from './limits.ts';
import {
  compilerPinTexts,
  packageNameTexts,
  packagePathTexts,
  rangeTexts,
  scriptCommands,
  scriptNameTexts,
  specManifestFields,
  versionTexts,
} from './manifest.fixtures.ts';
import { MANIFEST_FILE_NAME, projectManifestSchema } from './manifest.ts';
import { VERSION_PART_MAX } from './versions.ts';

const manifestJsonSchema = z.toJSONSchema(projectManifestSchema, { io: 'input', target: 'draft-7' });
const manifestJsonSchemaText = `${JSON.stringify(manifestJsonSchema, null, 2)}\n`;

// The validation and the completion of VS Code itself.
const languageService = getLanguageService({});
// JSON.parse returns any; the text is a JSON Schema of draft 7, which the language service takes.
const editorJsonSchema = JSON.parse(manifestJsonSchemaText) as JSONSchema;

languageService.configure({
  schemas: [{ uri: 'file:///schema.json', fileMatch: ['*'], schema: editorJsonSchema }],
});

const openDocument = (text: string): TextDocument =>
{
  return TextDocument.create(`file:///${MANIFEST_FILE_NAME}`, 'json', 0, text);
};

const findEditorMarks = async (manifest: unknown): Promise<Diagnostic[]> =>
{
  const document = openDocument(JSON.stringify(manifest));

  return languageService.doValidation(document, languageService.parseJSONDocument(document));
};

type Verdict = {
  isTakenByBell: boolean;
  isTakenByEditor: boolean;
};

const judgeManifest = async (manifest: unknown): Promise<Verdict> =>
{
  const marks = await findEditorMarks(manifest);

  return {
    isTakenByBell: projectManifestSchema.safeParse(manifest).success,
    isTakenByEditor: marks.length === 0,
  };
};

// Every refused range but the empty one is a difference of its own below, since the JSON Schema does not parse a range.
const unparsableRanges = rangeTexts.refused.filter((text) => text !== '');

const ruleCases: { rule: string; accepted: unknown[]; refused: unknown[]; build: (value: unknown) => unknown; }[] = [
  {
    rule: 'the package name',
    accepted: packageNameTexts.accepted,
    refused: packageNameTexts.refused.map((refused) => refused.text),
    build: (value) => ({ ...specManifestFields, name: value }),
  },
  {
    rule: 'the package name of a dependency',
    accepted: packageNameTexts.accepted,
    refused: packageNameTexts.refused.map((refused) => refused.text),
    build: (value) => ({ ...specManifestFields, dependencies: { [String(value)]: '^1.0.0' } }),
  },
  {
    rule: 'the version',
    accepted: versionTexts.accepted,
    refused: versionTexts.refused,
    build: (value) => ({ ...specManifestFields, version: value }),
  },
  {
    rule: 'the range',
    accepted: rangeTexts.accepted,
    refused: [''],
    build: (value) => ({ ...specManifestFields, dependencies: { text_utf8: value } }),
  },
  {
    rule: 'the pin',
    accepted: compilerPinTexts.accepted,
    refused: compilerPinTexts.refused.map((refused) => refused.text),
    build: (value) => ({ ...specManifestFields, rattle: value }),
  },
  {
    rule: 'the path in the package',
    accepted: packagePathTexts.accepted,
    refused: packagePathTexts.refused,
    build: (value) => ({ ...specManifestFields, readme: value }),
  },
  {
    rule: 'the script name',
    accepted: scriptNameTexts.accepted,
    refused: scriptNameTexts.refused,
    build: (value) => ({ ...specManifestFields, scripts: { [String(value)]: 'true' } }),
  },
  {
    rule: 'the script command',
    accepted: Object.values(scriptCommands.acceptedByName),
    refused: scriptCommands.refused,
    build: (value) => ({ ...specManifestFields, scripts: { dev: value } }),
  },
  {
    rule: 'the repository',
    accepted: ['https://github.com/acme/file_path', 'git+ssh://git@github.com/acme/file_path.git', null],
    refused: ['git@github.com:acme/file_path', 'github.com/acme/file_path', 'acme/file_path', ''],
    build: (value) => ({ ...specManifestFields, repository: value }),
  },
  {
    rule: 'the minimum release age',
    accepted: [0, MINIMUM_RELEASE_AGE_MAX_HOURS],
    refused: [-1, 1.5, MINIMUM_RELEASE_AGE_MAX_HOURS + 1, '72'],
    build: (value) => ({ ...specManifestFields, minimumReleaseAgeHours: value }),
  },
  {
    rule: 'the exclusion from the minimum release age',
    accepted: ['text_utf8', 'acme__*'],
    refused: ['*', 'acme_*', 'Acme__*'],
    build: (value) => ({ ...specManifestFields, minimumReleaseAgeExclude: [value] }),
  },
  {
    rule: 'the path dependency',
    accepted: [{ path: '../strings' }, { path: '../strings', version: '^2.1.0' }],
    refused: [{}, { path: '' }, { version: '^2.1.0' }, { path: '../strings', branch: 'main' }],
    build: (value) => ({ ...specManifestFields, dependencies: { acme__strings: value } }),
  },
  {
    rule: 'the proof declaration',
    accepted: [null, { proved: true }],
    refused: [{}, { proved: 'yes' }, { proved: true, admitted: [] }],
    build: (value) => ({ ...specManifestFields, proof: value }),
  },
  {
    rule: 'the description',
    // One emoji is two UTF-16 code units and one character of the bound.
    accepted: ['a', '👋'.repeat(MANIFEST_DESCRIPTION_MAX_LENGTH)],
    refused: ['', 'a'.repeat(MANIFEST_DESCRIPTION_MAX_LENGTH + 1), '👋'.repeat(MANIFEST_DESCRIPTION_MAX_LENGTH + 1)],
    build: (value) => ({ ...specManifestFields, description: value }),
  },
  {
    rule: 'the manifest',
    accepted: [specManifestFields],
    refused: [
      {},
      [],
      { ...specManifestFields, license: undefined },
      { ...specManifestFields, versoin: '1.0.0' },
      { ...specManifestFields, private: 'true' },
      { ...specManifestFields, unsafeDependencies: { text_utf8: { path: '../text_utf8' } } },
      { ...specManifestFields, failedProofDependencies: { text_utf8: '^2.0.0' } },
    ],
    build: (value) => value,
  },
];

const sharedVerdicts = ruleCases.flatMap((ruleCase) =>
{
  return [
    ...ruleCase.accepted.map((value) => ({ value: value, isTaken: true })),
    ...ruleCase.refused.map((value) => ({ value: value, isTaken: false })),
  ].map((verdict) => ({ ...verdict, rule: ruleCase.rule, manifest: ruleCase.build(verdict.value) }));
});

const missedByEditorVerdict: Verdict = { isTakenByBell: false, isTakenByEditor: true };
const markedByEditorVerdict: Verdict = { isTakenByBell: true, isTakenByEditor: false };

// The two judge every other manifest alike. bell has the last word, so an editor may miss a fault, or mark a manifest
// that bell takes.
const differences: { difference: string; verdict: Verdict; manifests: unknown[]; }[] = [
  {
    difference: 'a range that does not parse',
    verdict: missedByEditorVerdict,
    manifests: unparsableRanges.map((range) => ({ ...specManifestFields, dependencies: { text_utf8: range } })),
  },
  {
    difference: 'a license that is no SPDX expression',
    verdict: missedByEditorVerdict,
    manifests: ['', 'Proprietary', 'MIT OR'].map((license) => ({ ...specManifestFields, license: license })),
  },
  {
    difference: 'a name in two lists of dependencies',
    verdict: missedByEditorVerdict,
    manifests: [
      { ...specManifestFields, dependencies: { text_utf8: '1.0.0' }, unsafeDependencies: { text_utf8: '1.0.0' } },
    ],
  },
  {
    difference: 'a number of a version above the largest safe integer',
    verdict: missedByEditorVerdict,
    manifests: [{ ...specManifestFields, version: `1.0.${BigInt(VERSION_PART_MAX) + 1n}` }],
  },
  {
    difference: 'a version above 256 characters',
    verdict: missedByEditorVerdict,
    manifests: [{ ...specManifestFields, version: `1.0.0-${'a'.repeat(251)}` }],
  },
  {
    difference: 'a URL with a scheme and no valid host or port',
    verdict: missedByEditorVerdict,
    manifests: ['https://', 'http://[x', 'https://example.com:99999'].map((url) =>
    {
      return { ...specManifestFields, repository: url };
    }),
  },
  {
    difference: 'a URL with a space or a backslash, which the URL parser repairs and RFC 3986 refuses',
    verdict: markedByEditorVerdict,
    manifests: ['https://example.com/a b', ' https://example.com', 'https://example.com\\a'].map((url) =>
    {
      return { ...specManifestFields, repository: url };
    }),
  },
];

describe('schema/rattlebell.json', () =>
{
  it('is the JSON Schema of projectManifestSchema', async () =>
  {
    await expect(manifestJsonSchemaText).toMatchFileSnapshot('../schema/rattlebell.json');
  });
});

describe('the JSON Schema of the manifest in an editor', () =>
{
  it.each(sharedVerdicts)('judges $rule as bell does: $value, taken $isTaken', async (testCase) =>
  {
    expect(await judgeManifest(testCase.manifest)).toEqual({
      isTakenByBell: testCase.isTaken,
      isTakenByEditor: testCase.isTaken,
    });
  });

  it.each(differences)('differs on $difference', async (testCase) =>
  {
    for (const manifest of testCase.manifests)
    {
      expect(await judgeManifest(manifest)).toEqual(testCase.verdict);
    }
  });

  it('offers every key with its description in an empty manifest', async () =>
  {
    const document = openDocument('{}');
    const completion = await languageService.doComplete(
      document,
      { line: 0, character: 1 },
      languageService.parseJSONDocument(document),
    );
    const offered = completion?.items.map((item) => [item.label, item.documentation]) ?? [];
    const keys = Object.entries(projectManifestSchema.shape).map(([key, schema]) => [key, schema.meta()?.description]);

    expect(Object.fromEntries(offered)).toEqual(Object.fromEntries(keys));
  });

  it('marks a mistyped key at the key itself', async () =>
  {
    const marks = await findEditorMarks({ versoin: '1.0.0', ...specManifestFields });

    expect(marks.map((mark) => mark.range)).toEqual([
      { start: { line: 0, character: 1 }, end: { line: 0, character: 10 } },
    ]);
    expect(marks[0]?.message).toContain('versoin');
  });
});

describe('the examples of the manifest', () =>
{
  const { proof, dependencies } = projectManifestSchema.shape;
  const proofShape = proof.unwrap().unwrap().shape;
  const pathDependencyShape = dependencies.unwrap().valueType.options[1].shape;

  const exampleSources: { shape: Record<string, z.ZodType>; build: (field: Record<string, unknown>) => unknown; }[] = [
    { shape: projectManifestSchema.shape, build: (field) => ({ ...specManifestFields, ...field }) },
    { shape: proofShape, build: (field) => ({ ...specManifestFields, proof: { proved: true, ...field } }) },
    {
      shape: pathDependencyShape,
      build: (field) => ({ ...specManifestFields, dependencies: { acme__strings: { path: '../strings', ...field } } }),
    },
  ];

  const examples = exampleSources.flatMap((source) =>
  {
    return Object.entries(source.shape).flatMap(([key, schema]) =>
    {
      const values = z.array(z.unknown()).parse(schema.meta()?.examples ?? []);

      return values.map((value) => ({ key: key, value: value, manifest: source.build({ [key]: value }) }));
    });
  });

  it.each(examples)('pass bell and the editor: $key as $value', async (testCase) =>
  {
    expect(await judgeManifest(testCase.manifest)).toEqual({ isTakenByBell: true, isTakenByEditor: true });
  });
});
