import { specCompiler, specOtherCompiler } from '@rattlebell/contract/package-document.fixtures';

import type { VersionRefusalNotAccepted } from './version-refusals.ts';

// Why a project of specCompiler does not take a version of specAcceptedElsewhere.
export const specAcceptedElsewhereRefusal: VersionRefusalNotAccepted = {
  kind: 'not-accepted',
  state: 'accepted-elsewhere',
  acceptedCompiler: specOtherCompiler,
  judgedCompiler: specCompiler,
};
