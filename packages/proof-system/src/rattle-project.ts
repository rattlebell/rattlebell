// How a published package becomes crates of the compiler: which internal crates it has, what each crate depends on, which
// files are its sources, and the copy of them. For the registry, which imports this module from outside this repository.

// A caller of loadProofCrate must refuse a package whose internalCrates.faults is not empty: listPackageCrates lists the
// crates found alone, so the broken folder would drop out unseen.
export { copyCrateSources } from './cargo-rattle/project-folder.ts';
export { checkedRules } from './package/rules.ts';
export { loadProofCrate } from './proof-crate.ts';
export { listPackageCrates } from './proof-project.ts';
export { isCrateSourcePath } from './source-folders.ts';
