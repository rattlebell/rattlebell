import type { ArtifactKind } from '@rattlebell/contract/artifact-entry';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { AnswerSpecFile, SpecFileRequest, SpecHandedEntry } from './handed-entries.fixtures.ts';
import type { HandedEntryLoad } from './load-handed-entries.ts';

import { mkdir, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { requiredArtifactKinds, sumSizeBytes } from '@rattlebell/contract/artifact-entry';
import { buildEndingFetch } from '@rattlebell/contract/bound-fetch';
import { ARTIFACT_ENTRY_MAX_BYTES } from '@rattlebell/contract/limits';
import { describe, expect, it } from 'vitest';

import {
  buildSpecHandedEntry,
  buildSpecPlan,
  createSpecFileHost,
  getSpecArtifactUrl,
  waitForAbort,
} from './handed-entries.fixtures.ts';
import { loadHandedEntries } from './load-handed-entries.ts';

const jsonPlan = buildSpecPlan('acme__json', { acme__json: ['acme__json___codec'], acme__json___codec: [] });
const textPlan = buildSpecPlan('core_text', { core_text: [] });

type SpecLoad = {
  loads: HandedEntryLoad[];
  requests: SpecFileRequest[];
  entriesFolderPath: string;
};

type SpecLoadParams = {
  entries: { plan: ArtifactEntryPlan; entry: SpecHandedEntry; }[];
  plansBelow?: ArtifactEntryPlan[];
  // Those of a proof, unless a spec names others.
  neededKinds?: ArtifactKind[];
  roomBytes?: number;
  signal?: AbortSignal;
  answerFile?: AnswerSpecFile;
  entriesFolderPath?: string;
};

const runSpecLoad = async (params: SpecLoadParams): Promise<SpecLoad> =>
{
  const entriesFolderPath = params.entriesFolderPath ?? join(await createTemporaryFolder(), 'entries');
  const signal = params.signal ?? new AbortController().signal;
  const host = createSpecFileHost({
    files: new Map(params.entries.flatMap(({ entry }) => [...entry.files])),
    fetchOther: () => Promise.reject(new Error('The load asked for an address nobody handed it.')),
    answerFile: params.answerFile,
  });
  const loads = await loadHandedEntries({
    entries: params.entries.map(({ plan, entry }) =>
    {
      return { name: plan.inputs.name, version: plan.inputs.version, handed: entry.handed };
    }),
    plansBelow: params.plansBelow ?? params.entries.map(({ plan }) => plan),
    neededKinds: params.neededKinds ?? requiredArtifactKinds.proof,
    entriesFolderPath: entriesFolderPath,
    roomBytes: params.roomBytes ?? Number.MAX_SAFE_INTEGER,
    fetch: buildEndingFetch(host.fetch, signal),
    signal: signal,
  });

  return { loads: loads, requests: host.requests, entriesFolderPath: entriesFolderPath };
};

const buildSpecEntry = (plan: ArtifactEntryPlan): SpecLoadParams['entries'][number] =>
{
  return { plan: plan, entry: buildSpecHandedEntry(plan) };
};

// The crates taken of each entry, or why none is.
const listOutcomes = (run: SpecLoad): unknown[] =>
{
  return run.loads.map(({ outcome }) =>
  {
    return outcome.success ? outcome.value.map((crate) => crate.name).toSorted() : outcome.error;
  });
};

const jsonCrateNames = ['acme__json', 'acme__json___codec'];

// What the loader sets aside for an entry: its needed files, packed and unpacked.
const sumTakenBytes = (
  { entry }: SpecLoadParams['entries'][number],
  neededKinds: ArtifactKind[] = requiredArtifactKinds.proof,
): number =>
{
  const artifacts = entry.document.artifacts.filter((artifact) => neededKinds.includes(artifact.kind));

  return sumSizeBytes(artifacts, 'packed') + sumSizeBytes(artifacts, 'plain');
};

describe('loadHandedEntries', () =>
{
  it('lays the packed files of each crate down in a folder of its own, with the hashes of the unpacked ones', async () =>
  {
    const run = await runSpecLoad({ entries: [buildSpecEntry(jsonPlan), buildSpecEntry(textPlan)] });

    expect(listOutcomes(run)).toEqual([jsonCrateNames, ['core_text']]);
    expect((await readdir(run.entriesFolderPath)).toSorted()).toEqual([...jsonCrateNames, 'core_text']);

    for (const { outcome } of run.loads)
    {
      for (const crate of outcome.success ? outcome.value : [])
      {
        expect(crate.version).toBe('1.0.0');
        expect(crate.folderPath).toBe(join(run.entriesFolderPath, crate.name));
        expect((await readdir(crate.folderPath)).toSorted()).toEqual(
          Object.keys(crate.files).map((fileName) => `${fileName}.zst`).toSorted(),
        );
      }
    }
  });

  it('asks for nothing of an entry of another key, of a package below none, and of too large a document', async () =>
  {
    const json = buildSpecEntry(jsonPlan);
    const text = buildSpecEntry(textPlan);
    const otherText = buildSpecPlan('core_text', { core_text: [], core_text___table: [] });
    const largeJson = {
      ...json.entry,
      handed: {
        ...json.entry.handed,
        document: { ...json.entry.handed.document, sizeBytes: ARTIFACT_ENTRY_MAX_BYTES + 1 },
      },
    };
    const run = await runSpecLoad({
      entries: [{ plan: jsonPlan, entry: largeJson }, text, json],
      plansBelow: [jsonPlan, otherText],
    });
    const otherRun = await runSpecLoad({ entries: [text], plansBelow: [] });

    expect(listOutcomes(run)).toEqual(['unreadable', 'other-key', jsonCrateNames]);
    expect(run.requests.filter((request) => request.url.includes('core_text'))).toEqual([]);
    expect(run.requests.filter((request) => request.url.includes('entry.json'))).toHaveLength(1);
    expect(listOutcomes(otherRun)).toEqual(['other-key']);
    expect(otherRun.requests).toEqual([]);
  });

  it.each<{ title: string; reason: string; answerFile: AnswerSpecFile; }>([
    {
      title: 'a file is another one',
      reason: 'hash-mismatch',
      answerFile: (url) =>
      {
        return url === getSpecArtifactUrl('acme__json___codec.rti')
          ? Promise.resolve(new Response('other bytes'))
          : null;
      },
    },
    {
      title: 'the document is another one',
      reason: 'hash-mismatch',
      answerFile: (url) => url.includes('acme__json/entry.json') ? Promise.resolve(new Response('{}')) : null,
    },
    {
      title: 'a file is refused',
      reason: 'not-loaded',
      answerFile: (url) =>
      {
        return url === getSpecArtifactUrl('acme__json___codec.rti')
          ? Promise.resolve(new Response(null, { status: 403 }))
          : null;
      },
    },
    {
      title: 'the host of a file does not answer',
      reason: 'not-loaded',
      answerFile: (url) =>
      {
        return url === getSpecArtifactUrl('acme__json.rti') ? Promise.reject(new TypeError('fetch failed')) : null;
      },
    },
  ])('leaves no file of an entry, and takes the other, where $title', async ({ answerFile, reason }) =>
  {
    const run = await runSpecLoad({
      entries: [buildSpecEntry(jsonPlan), buildSpecEntry(textPlan)],
      answerFile: answerFile,
    });

    expect(listOutcomes(run)).toEqual([reason, ['core_text']]);
    expect(await readdir(run.entriesFolderPath)).toEqual(['core_text']);
  });

  it('ends at its time with what stands by then, and leaves no file of the rest', async () =>
  {
    const ending = new AbortController();
    const run = await runSpecLoad({
      entries: [buildSpecEntry(jsonPlan), buildSpecEntry(textPlan)],
      signal: ending.signal,
      answerFile: (url, signal) =>
      {
        if (!url.includes('acme__json___codec'))
        {
          return null;
        }

        // Long enough for the files of core_text, which wait for nothing.
        setTimeout(() =>
        {
          ending.abort();
        }, 500);

        return waitForAbort(url, signal);
      },
    });

    expect(listOutcomes(run)).toEqual(['out-of-time', ['core_text']]);
    expect(await readdir(run.entriesFolderPath)).toEqual(['core_text']);
  });

  it('asks for nothing once its time ran out', async () =>
  {
    const run = await runSpecLoad({ entries: [buildSpecEntry(textPlan)], signal: AbortSignal.abort() });

    expect(listOutcomes(run)).toEqual(['out-of-time']);
    expect(run.requests).toEqual([]);
  });

  it('takes an entry that fills its room, and none that is a byte larger', async () =>
  {
    const text = buildSpecEntry(textPlan);
    const sizeBytes = sumTakenBytes(text);
    const filled = await runSpecLoad({ entries: [text], roomBytes: sizeBytes });
    const exceeded = await runSpecLoad({ entries: [text], roomBytes: sizeBytes - 1 });

    expect(listOutcomes(filled)).toEqual([['core_text']]);
    expect(listOutcomes(exceeded)).toEqual(['no-room']);
    expect(await readdir(exceeded.entriesFolderPath)).toEqual([]);
    // The document alone.
    expect(exceeded.requests).toHaveLength(1);
  });

  it('asks for the needed files alone, and sets no room aside for the others', async () =>
  {
    const json = buildSpecEntry(jsonPlan);
    const neededKinds: ArtifactKind[] = ['rtc', 'typing'];
    const neededFileNames = jsonCrateNames.flatMap((name) => neededKinds.map((kind) => `${name}.${kind}`));
    const run = await runSpecLoad({
      entries: [json],
      neededKinds: neededKinds,
      roomBytes: sumTakenBytes(json, neededKinds),
    });
    const [load] = run.loads;
    const crates = load?.outcome.success === true ? load.outcome.value : [];

    expect(crates.flatMap((crate) => Object.keys(crate.files)).toSorted()).toEqual(neededFileNames.toSorted());
    expect(run.requests.map((request) => request.url).toSorted()).toEqual(
      [json.entry.handed.document.url, ...neededFileNames.map((name) => getSpecArtifactUrl(name))].toSorted(),
    );
  });

  it('counts the room of all entries together', async () =>
  {
    const json = buildSpecEntry(jsonPlan);
    const text = buildSpecEntry(textPlan);
    const run = await runSpecLoad({
      entries: [json, text],
      roomBytes: sumTakenBytes(json) + sumTakenBytes(text) - 1,
    });

    expect(listOutcomes(run).filter((outcome) => outcome === 'no-room')).toHaveLength(1);
  });

  it('gives the room of an entry it removed back to a later one', async () =>
  {
    // Eight load at once, so the ninth starts once one of them ended.
    const plans = Array.from({ length: 9 }, (_, i) => buildSpecPlan(`acme__part${i}`, { [`acme__part${i}`]: [] }));
    const entries = plans.map((plan) => buildSpecEntry(plan));
    const files = new Map(entries.flatMap(({ entry }) => [...entry.files]));
    const sizes = entries.map((entry) => sumTakenBytes(entry));
    const lastStart = Promise.withResolvers<null>();
    const run = await runSpecLoad({
      entries: entries,
      roomBytes: sizes.slice(0, 8).reduce((sum, sizeBytes) => sum + sizeBytes, 0),
      answerFile: async (url) =>
      {
        if (url.includes('acme__part0.'))
        {
          return new Response('other bytes');
        }

        if (url.includes('acme__part8/'))
        {
          lastStart.resolve(null);
        }

        // The seven beside the first one hold their room until the ninth starts.
        if (url.includes('.zst'))
        {
          await lastStart.promise;
        }

        return new Response(new Uint8Array(files.get(url) ?? []));
      },
    });

    expect(listOutcomes(run)).toEqual(['hash-mismatch', ...plans.slice(1).map((plan) => [plan.inputs.name])]);
  });

  it('writes nothing through a link that stands in the place of its folder', async () =>
  {
    const home = await createTemporaryFolder();
    const otherFolderPath = await createTemporaryFolder();
    const entriesFolderPath = join(home, 'entries');

    await symlink(otherFolderPath, entriesFolderPath);

    const run = await runSpecLoad({ entries: [buildSpecEntry(textPlan)], entriesFolderPath: entriesFolderPath });

    expect(listOutcomes(run)).toEqual(['not-loaded']);
    expect(run.requests).toEqual([]);
    expect(await readdir(otherFolderPath)).toEqual([]);
  });

  it('writes into no folder that stood before it', async () =>
  {
    const entriesFolderPath = join(await createTemporaryFolder(), 'entries');

    await mkdir(entriesFolderPath);

    const run = await runSpecLoad({ entries: [buildSpecEntry(textPlan)], entriesFolderPath: entriesFolderPath });

    expect(listOutcomes(run)).toEqual(['not-loaded']);
  });
});
