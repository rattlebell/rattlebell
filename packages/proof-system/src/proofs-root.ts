// The root of the proofs of a crate, a library and a program alike, relative to the folder of the crate.
export const PROOFS_ROOT_PATH = 'proofs/Lib.antt';

// Lets the proof system prove by itself each goal of the crate that follows from its hypotheses. Laid out as the
// formatter does it, so a fresh file passes bell fmt --check.
export const DEFAULT_TACTIC_PROOFS_TEXT = `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where
pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
`;
