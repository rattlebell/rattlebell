import type { LockedTestedToolchain } from '@rattlebell/contract/lockfile';
import type { IndexTestedToolchain } from '@rattlebell/contract/toolchains';

import { indexTestedToolchainSchema } from '@rattlebell/contract/toolchains';
import { TESTED_TOOLCHAIN_FIXTURE } from '@rattlebell/contract/toolchains.fixtures';

import { toLockedTestedToolchain } from '../toolchain/tested-toolchain.ts';
import { SPEC_RATTLE } from './project-crates.ts';

// Based on the commit the spec project pins.
export const specIndexTestedToolchain: IndexTestedToolchain = indexTestedToolchainSchema.parse({
  ...TESTED_TOOLCHAIN_FIXTURE,
  rattle: SPEC_RATTLE,
});

export const specLockedTestedToolchain: LockedTestedToolchain = toLockedTestedToolchain(specIndexTestedToolchain);
