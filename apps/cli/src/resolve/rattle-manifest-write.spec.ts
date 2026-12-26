import { describe, expect, it } from 'vitest';

import type { RattleManifest } from '@rattlebell/contract/rattle-manifest';

import { rattleManifestSchema } from '@rattlebell/contract/rattle-manifest';

import { formatJsonFileText } from './json-text.ts';
import { decideRattleManifestWrite } from './rattle-manifest-write.ts';

const rootCrate = { path: '.', deps: ['core', 'std', 'file_path'] };
const filePathCrate = { path: '.rattlebell/rattle/file_path', deps: ['core', 'std'] };
const wantedJson = { name: 'app', version: '1.0.0', crates: { file_path: filePathCrate, app: rootCrate } };
const wanted = rattleManifestSchema.parse(wantedJson);
const wantedText = formatJsonFileText(wanted);

describe('decideRattleManifestWrite', () =>
{
  it.each([
    { title: 'no file', existingText: null },
    { title: 'its file of an older version', existingText: formatJsonFileText({ ...wantedJson, version: '0.9.0' }) },
    {
      title: 'its file from before the first dependency',
      existingText: formatJsonFileText({ ...wantedJson, crates: { app: { path: '.', deps: ['core', 'std'] } } }),
    },
    { title: 'its file with the wanted manifest', existingText: wantedText },
    {
      title: 'its file whose version alone the author changed',
      existingText: formatJsonFileText({ ...wantedJson, version: '2.0.0' }),
    },
    {
      title: 'its file with a program that is gone, and one whose name another crate has',
      existingText: formatJsonFileText({
        ...wantedJson,
        crates: {
          ...wantedJson.crates,
          serve: { path: 'bins/serve', deps: ['core', 'std', 'file_path', 'app'] },
          program: { path: 'bins/app', deps: ['core', 'std', 'file_path', 'app'] },
          program_1: { path: 'bins/2048', deps: ['core', 'std', 'file_path', 'app'] },
        },
      }),
    },
    {
      title: 'its file whose root crate lost a package to the author',
      existingText: formatJsonFileText({
        ...wantedJson,
        crates: { ...wantedJson.crates, app: { path: '.', deps: ['core', 'std'] } },
      }),
    },
  ])('writes the wanted manifest over $title', (testCase) =>
  {
    expect(decideRattleManifestWrite(testCase.existingText, wanted)).toEqual(wanted);
  });

  it('knows its own file again when the keys of the wanted manifest stand in another order', () =>
  {
    const reordered: RattleManifest = { crates: wanted.crates, version: wanted.version, name: wanted.name };
    const writtenText = formatJsonFileText(decideRattleManifestWrite(null, reordered));

    expect(writtenText).toBe(wantedText);
    expect(decideRattleManifestWrite(writtenText, reordered)).toEqual(wanted);
  });

  it.each([
    { title: 'is empty', existingText: '' },
    { title: 'is not JSON', existingText: wantedText.slice(0, -3) },
    { title: 'holds a setting of its own', existingText: formatJsonFileText({ ...wantedJson, unproved: ['app'] }) },
    { title: 'has another indent', existingText: `${JSON.stringify(wantedJson, null, 4)}\n` },
    { title: 'ends without a newline', existingText: wantedText.trimEnd() },
    {
      title: 'has its keys in another order',
      existingText: formatJsonFileText({ version: '1.0.0', name: 'app', crates: wantedJson.crates }),
    },
    {
      title: 'has its root crate elsewhere',
      existingText: formatJsonFileText({
        ...wantedJson,
        crates: { ...wantedJson.crates, app: { ...rootCrate, path: 'app' } },
      }),
    },
    { title: 'has no root crate', existingText: formatJsonFileText({ ...wantedJson, crates: {} }) },
    {
      title: 'has a crate in a folder of the author',
      existingText: formatJsonFileText({
        ...wantedJson,
        crates: { app: rootCrate, file_path: { ...filePathCrate, path: 'vendor/file_path' } },
      }),
    },
    {
      title: 'has a program under a name of the author',
      existingText: formatJsonFileText({
        ...wantedJson,
        crates: { ...wantedJson.crates, server: { path: 'bins/serve', deps: ['core', 'std'] } },
      }),
    },
    {
      title: 'has a program under a name of the author, whose folder no crate can be named like',
      existingText: formatJsonFileText({
        ...wantedJson,
        crates: { ...wantedJson.crates, game: { path: 'bins/2048', deps: ['core', 'std'] } },
      }),
    },
    {
      title: 'has a crate of the author in a folder no program can have',
      existingText: formatJsonFileText({
        ...wantedJson,
        crates: { ...wantedJson.crates, my_tool: { path: 'bins/my-tool', deps: ['core', 'std'] } },
      }),
    },
    {
      title: 'has a crate that climbs out of the folder of bell',
      existingText: formatJsonFileText({
        ...wantedJson,
        crates: { app: rootCrate, file_path: { ...filePathCrate, path: '.rattlebell/rattle/../../file_path' } },
      }),
    },
    {
      title: 'has the form of cargo-rattle new and a library crate of the author',
      existingText: formatJsonFileText({
        name: 'app',
        version: '0.1.0',
        crates: { app: { path: '.', deps: ['std', 'heap'] } },
      }),
    },
    {
      title: 'has the library crates of bell in another order',
      existingText: formatJsonFileText({ ...wantedJson, crates: { app: { path: '.', deps: ['std', 'core'] } } }),
    },
  ])('keeps a file that $title as the one of its author', (testCase) =>
  {
    expect(decideRattleManifestWrite(testCase.existingText, wanted)).toBeNull();
  });
});
