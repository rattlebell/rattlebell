import type { ArtifactKind } from '@rattlebell/contract/artifact-entry';
import type { CrateName } from '@rattlebell/contract/names';

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { artifactKinds, buildArtifactFileName } from '@rattlebell/contract/artifact-entry';
import { crateNameSchema } from '@rattlebell/contract/names';
import { getMadeCratesFolderPath } from '@rattlebell/proof-system/cargo-rattle';

// The files a proof left, each text by the name of its crate and its kind. This file loads without vitest, since the
// image runs checks over such files too.
export type SpecArtifactTexts = Record<string, Partial<Record<ArtifactKind, string>>>;

export const buildSpecArtifactText = (crateName: string, kind: ArtifactKind): string =>
{
  return `the ${kind} of ${crateName}\n`.repeat(100);
};

// One text of its own for each kind of each crate.
export const buildSpecArtifactTexts = (crateNames: string[], kinds: readonly ArtifactKind[]): SpecArtifactTexts =>
{
  return Object.fromEntries(crateNames.map((crateName) =>
  {
    const texts = kinds.map((kind) => [kind, buildSpecArtifactText(crateName, kind)] as const);

    return [crateName, Object.fromEntries(texts)];
  }));
};

export const getSpecArtifactPath = (params: {
  proofFolderPath: string;
  crateName: CrateName;
  kind: ArtifactKind;
}): string =>
{
  return join(
    getMadeCratesFolderPath(params.proofFolderPath),
    params.crateName,
    buildArtifactFileName(params.crateName, params.kind),
  );
};

// Writes each text where the proof leaves the file of its crate and kind.
export const saveSpecArtifacts = async (proofFolderPath: string, artifactTexts: SpecArtifactTexts): Promise<void> =>
{
  for (const [name, texts] of Object.entries(artifactTexts))
  {
    const crateName = crateNameSchema.parse(name);

    for (const kind of artifactKinds)
    {
      const text = texts[kind];

      if (text !== undefined)
      {
        const filePath = getSpecArtifactPath({ proofFolderPath: proofFolderPath, crateName: crateName, kind: kind });

        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, text);
      }
    }
  }
};
