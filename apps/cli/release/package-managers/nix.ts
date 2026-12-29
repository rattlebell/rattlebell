import type { Integrity, Version } from '@rattlebell/contract/versions';

import { formatJsonFileText } from './json-text.ts';

// What packaging/nix/package.nix reads: the release it takes from npm, and the integrity of its tarball, which Nix takes
// as it stands.
export const buildNixRelease = (version: Version, tarballIntegrity: Integrity): string =>
{
  return formatJsonFileText({ version: version, hash: tarballIntegrity });
};
