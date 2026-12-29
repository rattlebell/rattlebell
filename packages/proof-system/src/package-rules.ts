import type { NestedPackageRule } from './package-entries.ts';

import {
  CRATE_NAME_MAX_LENGTH,
  CRATE_NAME_READ_MAX_LENGTH,
  PACKAGE_INTERNAL_CRATE_MAX_COUNT,
} from '@rattlebell/contract/limits';

// What a reader holds the crates below bins/ and crates/ of a package to.
export type PackageRules = {
  // Of the name an internal crate has for the compiler.
  crateNameMaxLength: number;
  // null for no bound.
  internalCrateMaxCount: number | null;
  nestedPackages: NestedPackageRule;
};

// For the project a person works on, which may never be published.
export const projectRules: PackageRules = {
  crateNameMaxLength: CRATE_NAME_MAX_LENGTH,
  internalCrateMaxCount: null,
  nestedPackages: 'left-alone',
};

// For every other package on this machine. A newer bell may have packed it under a longer name.
export const dependencyRules: PackageRules = {
  crateNameMaxLength: CRATE_NAME_READ_MAX_LENGTH,
  internalCrateMaxCount: null,
  nestedPackages: 'left-alone',
};

// For a package about to be packed or published.
export const packedRules: PackageRules = {
  crateNameMaxLength: CRATE_NAME_MAX_LENGTH,
  internalCrateMaxCount: PACKAGE_INTERNAL_CRATE_MAX_COUNT,
  nestedPackages: 'left-alone',
};

// For a published package under its check. An older bell packed a nested package too, and one left alone here would read
// as proved.
export const checkedRules: PackageRules = {
  crateNameMaxLength: CRATE_NAME_READ_MAX_LENGTH,
  internalCrateMaxCount: PACKAGE_INTERNAL_CRATE_MAX_COUNT,
  nestedPackages: 'refused',
};
