import type { CheckCommandJsonDocument } from '@rattlebell/contract/command-json';

import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { platformCheckSchema } from '@rattlebell/contract/platform-checks';

export const CHECK_RATTLE = 'b'.repeat(40);

export const pendingCheck = platformCheckSchema.parse({
  name: 'acme__parser',
  version: '1.4.0',
  rattle: CHECK_RATTLE,
  dependencies: { core_text: '2.0.1' },
  queuedAt: '2026-12-20T10:00:00.000Z',
  state: 'pending',
});

export const goalFailedRefusal = {
  kind: 'goal-failed',
  step: 'theorem',
  goal: 'parse_total',
  place: { path: 'src/lib.rt', line: 12, column: 3 },
};

export const dependencyEntry = { name: 'core_text', version: '2.0.1', state: 'accepted' };
export const acceptedVersionEntry = { name: 'acme__parser', version: '1.4.0', state: 'accepted' };
export const goalFailedVersionEntry = {
  name: 'acme__parser',
  version: '1.4.0',
  state: 'refused',
  refusal: goalFailedRefusal,
};

export const resultIdentity = {
  formatVersion: 1,
  name: 'acme__parser',
  version: '1.4.0',
  rattle: CHECK_RATTLE,
  target: 'x86_64-linux',
};
export const undecidedDocument = { ...resultIdentity, state: 'undecided' };

export const checkProvenance = {
  checkRule: 2,
  toolchainIntegrity: `sha256-${'A'.repeat(43)}=`,
  proofKitIntegrity: null,
  bellVersion: '0.4.0',
};

// What bell check prints, by default one that ran for the target of the check.
export const buildCheckOutput = (
  packages: unknown[],
  madeWith: { target?: string; provenance?: unknown; } = {
    target: resultIdentity.target,
    provenance: checkProvenance,
  },
): CheckCommandJsonDocument =>
{
  return checkCommandJsonDocumentSchema.parse({ ok: true, result: { ...madeWith, packages: packages } });
};
