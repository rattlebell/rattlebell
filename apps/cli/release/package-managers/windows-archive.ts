import type { Integrity, Version } from '@rattlebell/contract/versions';

import { buildBinaryArchiveName } from '../binary-names.ts';

export const windowsArchiveName = buildBinaryArchiveName('win32', 'x64');

// The archive of that name in one release, as the manifests of Scoop and winget name it.
export type WindowsArchive = {
  version: Version;
  archiveUrl: string;
  archiveIntegrity: Integrity;
};
