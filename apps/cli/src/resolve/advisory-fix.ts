import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import type { HeldFix } from './held-fix.ts';
import type { AffectedVersion } from './locked-versions.ts';
import type { LoadDocument, LocalPackage } from './resolve.ts';

export type AdvisoryFix = {
  // With the toolchains of the lockfile the fix started from, so an install of it keeps both.
  lockfile: LockfileFormat2;
  // What the lockfile above no longer holds.
  resolved: AffectedVersion[];
  held: HeldFix[];
};

export const planAdvisoryFix = (params: {
  root: ProjectManifest;
  // The one the lockfile holds; null for a project without a pin.
  compiler: CompilerIdentity | null;
  // The path dependencies of the root and of each other, by crate name.
  locals: Record<PackageName, LocalPackage>;
  loadDocument: LoadDocument;
  now: Date;
  lockfile: LockfileFormat2;
  // Of the AdvisoryReport of the lockfile.
  affected: AffectedVersion[];
  // The value of --registry the commands of the steps need, null for none.
  registry: string | null;
}): Promise<BellResult<AdvisoryFix>> =>
{
  return Promise.resolve({ success: true, value: { lockfile: params.lockfile, resolved: [], held: [] } });
};
