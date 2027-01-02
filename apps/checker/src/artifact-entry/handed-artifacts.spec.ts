import type { ArtifactEntry, ArtifactKind } from '@rattlebell/contract/artifact-entry';
import type { HandedEntry } from '@rattlebell/contract/check-assignment';

import { requiredArtifactKinds } from '@rattlebell/contract/artifact-entry';
import { describe, expect, it } from 'vitest';

import { selectTakenCrates } from './handed-artifacts.ts';
import { buildSpecHandedEntry, buildSpecPlan, getSpecArtifactUrl } from './handed-entries.fixtures.ts';

// The crate bench stands above the main one, so nothing a package above reaches it.
const plan = buildSpecPlan('acme__http', {
  acme__http: ['acme__http___codec'],
  acme__http___codec: [],
  acme__http___bench: ['acme__http'],
});
const otherPlan = buildSpecPlan('acme__http', { acme__http: [] });

const { handed, document: specDocument } = buildSpecHandedEntry(plan);

const leaveOutUrl = (fileName: string): HandedEntry =>
{
  const artifactUrls = Object.entries(handed.artifactUrls).filter(([name]) => name !== fileName);

  return { ...handed, artifactUrls: Object.fromEntries(artifactUrls) };
};

// As a proof takes them, unless a spec changes it.
const selectSpecCrates = (
  changes: Partial<Parameters<typeof selectTakenCrates>[0]> = {},
): ReturnType<typeof selectTakenCrates> =>
{
  return selectTakenCrates({
    handed: handed,
    plan: plan,
    document: specDocument,
    neededKinds: requiredArtifactKinds.proof,
    ...changes,
  });
};

describe('selectTakenCrates', () =>
{
  it.each<{ title: string; neededKinds: ArtifactKind[]; }>([
    { title: 'each kind of a proof', neededKinds: requiredArtifactKinds.proof },
    { title: 'two kinds', neededKinds: ['rtc', 'typing'] },
  ])('takes $title alone, of the main crate and of each internal one it reaches', ({ neededKinds }) =>
  {
    const selected = selectSpecCrates({ neededKinds: neededKinds });
    const crates = selected.success ? selected.value : [];

    expect(crates.map((crate) => crate.name).toSorted()).toEqual(['acme__http', 'acme__http___codec']);

    for (const crate of crates)
    {
      expect(crate.artifacts).toEqual(neededKinds.map((kind) =>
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
    expect(selectSpecCrates({ document: document })).toEqual({ success: false, error: 'other-key' });
  });

  it.each(['acme__http.rti', 'acme__http___codec.rti'])('takes nothing of an entry without an address of %s', (name) =>
  {
    expect(selectSpecCrates({ handed: leaveOutUrl(name) })).toEqual({ success: false, error: 'incomplete' });
  });

  it('misses no address of a kind that is not needed', () =>
  {
    const selected = selectSpecCrates({ handed: leaveOutUrl('acme__http.rti'), neededKinds: ['rtc', 'typing'] });

    expect(selected.success).toBe(true);
  });

  it('takes nothing of a document that lacks a file the proof needs', () =>
  {
    const artifacts = specDocument.artifacts.filter((artifact) => artifact.crateName !== 'acme__http___codec');

    expect(selectSpecCrates({ document: { ...specDocument, artifacts: artifacts } })).toEqual({
      success: false,
      error: 'incomplete',
    });
  });

  it('takes the same crates, whatever order the list names them in', () =>
  {
    const reversedPlan = { ...plan, inputs: { ...plan.inputs, crates: plan.inputs.crates.toReversed() } };

    expect(selectSpecCrates({ plan: reversedPlan })).toMatchObject({
      success: true,
      value: [{ name: 'acme__http___codec' }, { name: 'acme__http' }],
    });
  });

  it('misses no address of a crate the main one does not reach', () =>
  {
    expect(selectSpecCrates({ handed: leaveOutUrl('acme__http___bench.rti') }).success).toBe(true);
  });
});
