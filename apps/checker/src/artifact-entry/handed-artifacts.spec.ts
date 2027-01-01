import type { ArtifactEntry } from '@rattlebell/contract/artifact-entry';
import type { HandedEntry } from '@rattlebell/contract/check-assignment';

import { parseArtifactEntry, requiredArtifactKinds } from '@rattlebell/contract/artifact-entry';
import { describe, expect, it } from 'vitest';

import { isHandedEntryPlanned, selectTakenCrates } from './handed-artifacts.ts';
import { buildSpecHandedEntry, buildSpecPlan, getSpecArtifactUrl } from './handed-entries.fixtures.ts';

// The crate bench stands above the main one, so nothing a package above reaches it.
const plan = buildSpecPlan('acme__http', {
  acme__http: ['acme__http___codec'],
  acme__http___codec: [],
  acme__http___bench: ['acme__http'],
});
const otherPlan = buildSpecPlan('acme__http', { acme__http: [] });

const { handed, files } = buildSpecHandedEntry(plan);

const loadSpecDocument = (): ArtifactEntry =>
{
  const document = parseArtifactEntry(files.get(handed.document.url)?.toString('utf8') ?? '');

  if (!document.success)
  {
    throw new Error(`The entry of the spec is faulty: ${document.error.kind}.`);
  }

  return document.value;
};

const specDocument = loadSpecDocument();

const leaveOutUrl = (fileName: string): HandedEntry =>
{
  const artifactUrls = Object.entries(handed.artifactUrls).filter(([name]) => name !== fileName);

  return { ...handed, artifactUrls: Object.fromEntries(artifactUrls) };
};

describe('isHandedEntryPlanned', () =>
{
  it('holds for an entry of the key of the plan alone', () =>
  {
    expect(isHandedEntryPlanned(handed, plan)).toBe(true);
    expect(isHandedEntryPlanned(handed, otherPlan)).toBe(false);
  });
});

describe('selectTakenCrates', () =>
{
  it('takes each required file of the main crate and of each internal one it reaches', () =>
  {
    const selected = selectTakenCrates({ handed: handed, plan: plan, document: specDocument });
    const crates = selected.success ? selected.value : [];

    expect(crates.map((crate) => crate.name).toSorted()).toEqual(['acme__http', 'acme__http___codec']);

    for (const crate of crates)
    {
      expect(crate.artifacts).toEqual(requiredArtifactKinds.proof.map((kind) =>
      {
        const fileName = `${crate.name}.${kind}`;
        const listed = specDocument.artifacts.find((entry) => entry.crateName === crate.name && entry.kind === kind);

        return {
          fileName: fileName,
          signedUrl: getSpecArtifactUrl(fileName),
          plain: listed?.plain,
          packed: listed?.packed,
        };
      }));
    }
  });

  it.each<{ title: string; document: ArtifactEntry; }>([
    { title: 'states another key', document: { ...specDocument, key: otherPlan.key } },
    { title: 'states the key of the plan over other inputs', document: { ...specDocument, inputs: otherPlan.inputs } },
  ])('takes nothing of a document that $title', ({ document }) =>
  {
    expect(selectTakenCrates({ handed: handed, plan: plan, document: document })).toEqual({
      success: false,
      error: 'other-key',
    });
  });

  it.each(['acme__http.rti', 'acme__http___codec.rti'])('takes nothing of an entry without an address of %s', (name) =>
  {
    expect(selectTakenCrates({ handed: leaveOutUrl(name), plan: plan, document: specDocument })).toEqual({
      success: false,
      error: 'incomplete',
    });
  });

  it('takes nothing of a document that lacks a file the proof needs', () =>
  {
    const artifacts = specDocument.artifacts.filter((artifact) => artifact.crateName !== 'acme__http___codec');

    expect(selectTakenCrates({ handed: handed, plan: plan, document: { ...specDocument, artifacts: artifacts } }))
      .toEqual({ success: false, error: 'incomplete' });
  });

  it('takes the same crates, whatever order the list names them in', () =>
  {
    const reversedPlan = { ...plan, inputs: { ...plan.inputs, crates: plan.inputs.crates.toReversed() } };
    const selected = selectTakenCrates({ handed: handed, plan: reversedPlan, document: specDocument });

    expect(selected).toMatchObject({
      success: true,
      value: [{ name: 'acme__http___codec' }, { name: 'acme__http' }],
    });
  });

  it('misses no address of a crate the main one does not reach', () =>
  {
    const selected = selectTakenCrates({
      handed: leaveOutUrl('acme__http___bench.rti'),
      plan: plan,
      document: specDocument,
    });

    expect(selected.success).toBe(true);
  });
});
