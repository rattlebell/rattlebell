import type { Integrity, Version } from '@rattlebell/contract/versions';
import type { ManifestFile } from './manifest-file.ts';

import { buildJsonFile } from './manifest-file.ts';

// What packaging/nix/package.nix reads: the release it takes from npm, and the integrity of its tarball, which Nix takes
// as it stands.
export const buildNixRelease = (version: Version, tarballIntegrity: Integrity): ManifestFile =>
{
  return buildJsonFile('nix/release.json', { version: version, hash: tarballIntegrity });
};
