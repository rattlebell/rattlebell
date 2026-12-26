// Which files of a package are the sources of its crate, and the copy of them, for the registry, which imports this
// module from outside this repository.
export { copyCrateSources } from './cargo-rattle/project-folder.ts';
export { isCrateSourcePath } from './cargo-rattle/tool-project.ts';
