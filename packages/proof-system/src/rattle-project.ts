// What an editor needs to read a project as a proof reads it: the manifest of its crates, wherever they stand, and the
// copy of the sources of one crate.
export { copyCrateSources } from './cargo-rattle/project-folder.ts';
export { buildRattleManifest } from './cargo-rattle/tool-project.ts';
