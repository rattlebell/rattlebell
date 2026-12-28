import type {
  CheckAnswer,
  CheckProvenance,
  ProofSystemIdentity,
  SourcePlace,
  UnprovedGoal,
} from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import type { ProofDeclaration } from '@rattlebell/contract/manifest';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Integrity, Version } from '@rattlebell/contract/versions';

// What proves, builds, reads, and formats a project, for bell, for the platform checker, and for any other program. It
// speaks in the terms of rattlebell alone: which tool stands behind it, how that one is called, and which files it wants
// is known to its adapter only.

// One package of a project, which is one crate of the same name, without the programs beside it.
export type ProofCrate = {
  name: PackageName;
  version: Version;
  kind: 'library' | 'program';
  // Absolute. Its sources stand below it, and every place an answer names is relative to it.
  folderPath: string;
  // The root file of the crate, relative to folderPath, such as src/lib.rt.
  rootFilePath: string;
  // The packages it names itself, each a crate of the same project. The crates of the library of the compiler are no
  // packages, so none stands here.
  dependencyNames: PackageName[];
  // What the package declares as unproved, each list empty where it declares none. A crate that declares one the proof
  // system does not check is answered uncheckable with the cause setting-unsupported, never refused for it.
  unprovedModules: ProofDeclaration['unprovedModules'];
  axioms: ProofDeclaration['axioms'];
};

// A program of the root package beside its crate, in a folder of its own.
export type ProofProgram = {
  name: ProgramName;
  // Relative to the folder of the root, such as bins/serve. Its sources stand below it.
  folderPath: string;
  // Relative to folderPath, such as src/main.rt.
  rootFilePath: string;
};

export type PackagePrograms = {
  // In the order of their names.
  found: ProofProgram[];
  // Why something in the folder of the programs is none, each a sentence without its full stop. A project with one is
  // rejected, since a program left out in silence would read as proved.
  faults: string[];
};

export type ProofProject = {
  // Each crate after every crate it depends on, so the last one is the root.
  crates: ProofCrate[];
  // Of the root alone. Each may use what the root depends on, and the root itself where that is a library.
  programs: PackagePrograms;
};

// A toolchain as it stands unpacked on this machine, enough to build and to read contracts; one for a Mac builds alone.
export type InstalledToolchain = {
  compiler: CompilerIdentity;
  integrities: ToolchainIntegrities;
  // Absolute. Every archive of the toolchain is unpacked into it.
  folderPath: string;
};

// A toolchain with its proof kit, which a proof needs. With the identity of the proof system and the version of bell,
// its integrities are the provenance of an answer.
export type InstalledProofToolchain = InstalledToolchain & {
  integrities: Pick<CheckProvenance, keyof ToolchainIntegrities>;
};

export type ProjectRun = {
  project: ProofProject;
  toolchain: InstalledToolchain;
  // Absolute. The proof system alone writes there, and a later run with the same folder may be faster by what it finds.
  // Whoever can write there can change an answer, so a program others rely on passes a new folder.
  workFolderPath: string;
  // null for a run without a bound.
  timeoutSeconds: number | null;
  // Takes each line a person may read while the run goes on, in no fixed form. A routine line says nothing the outcome
  // does not, so a program may leave it out; the proof system answers false for each line it does not know.
  reportLine: (line: string, isRoutine: boolean) => void;
};

export type ProofRun = ProjectRun & { toolchain: InstalledProofToolchain; };

// A build for development compiles fast; one for release takes longer, for a program that runs faster.
export type BuildMode = 'development' | 'release';

// Runs of both modes may share a work folder: each finds there what an earlier run of its own mode left.
export type BuildRun = ProjectRun & { mode: BuildMode; };

export type CrateAnswer<TAnswer extends CheckAnswer = CheckAnswer> = {
  name: PackageName;
  version: Version;
  // Whole, within the limits of the contract, and with the causes that come from a crate below filled in.
  answer: TAnswer;
};

type NamedValue = {
  // As the author calls it, such as balance.old for a parameter or now.i for the variable of a loop.
  name: string;
  value: string;
};

// Values for which everything known at a goal holds and the goal does not. They hint that the code, its contract, or an
// invariant lacks something, and are no counterexample: an invariant that says too little admits values no run reaches.
export type BreakingValues = {
  // At least one. The prover can have chosen more, which the proof system has no name for or cannot write as a number.
  values: NamedValue[];
  // Why they say less than that; null where the proof system names no reason.
  caveat: string | null;
};

// What holds at a goal, so its proof may use it.
export type KnownFact = {
  name: string;
  text: string;
};

// What the proof of a function takes from proofs/Invariants.antt, such as the invariant of a loop. It does not say
// whether the author wrote it yet.
type AuthorGiven = {
  name: string;
  // What it has to be, which is no statement that holds.
  type: string;
};

// A text for the proofs of the package.
export type ProofPaste = {
  // What the text is. answer: a file with its header that states the answer to the goal, with a tactic to start from.
  // default-tactic: one line to add to the file. invariants: a file with its header, and `..` where the author has to
  // write. other: nothing more is known of it.
  purpose: 'answer' | 'default-tactic' | 'invariants' | 'other';
  // Relative to the folder of the package, without a slash at its end. In a folder, any module will do.
  destination: { kind: 'file' | 'folder'; path: string; };
  text: string;
};

// What the proof system says of an open goal beside it. A field is absent where it does not say it in a form its adapter
// knows; null and an empty list say that it names none.
export type GoalDetails = {
  // null says nothing about the goal, also not that the prover found no such values, which notes may hold.
  brokenBy?: BreakingValues | null;
  facts?: KnownFact[];
  givens?: AuthorGiven[];
  // What the prover said of its attempt, in its own terms.
  notes?: string[];
  pastes?: ProofPaste[];
};

export type OpenGoal = UnprovedGoal & GoalDetails;

type RefusedAnswer = Extract<CheckAnswer, { state: 'refused'; }>;

type GoalsUnprovedCause = Extract<RefusedAnswer['cause'], { kind: 'goals-unproved'; }>;

type DetailedGoalsUnprovedCause = Omit<GoalsUnprovedCause, 'goals'> & { goals: OpenGoal[]; };

type DetailedRefusedAnswer = Omit<RefusedAnswer, 'cause'> & {
  cause: Exclude<RefusedAnswer['cause'], GoalsUnprovedCause> | DetailedGoalsUnprovedCause;
};

// The answer with what the proof system says of each open goal. No check stores one.
export type DetailedAnswer = Exclude<CheckAnswer, RefusedAnswer> | DetailedRefusedAnswer;

// A program of the root whose proof a run made.
export type ProvedProgram = {
  name: ProgramName;
  // Absolute, below the work folder. The proof system does not read the file, so what is no file of this integrity is
  // not the program it proved.
  filePath: string;
  integrity: Integrity;
};

export type ProofOutcome = {
  // Every program of the root where the run accepted each crate, else none.
  programs: ProvedProgram[];
  // One per crate, in the order of the project. A run that ended without a verdict, or at its timeout, answers
  // undecided for every crate, also one it had found an open goal of; a run that ended at what it found in one crate
  // answers undecided with the cause not-reached for each crate it did not decide.
  crates: CrateAnswer[];
};

export type DetailedProofOutcome = {
  // As in ProofOutcome.
  crates: CrateAnswer<DetailedAnswer>[];
};

// An error of the compiler in the sources of a project.
export type SourceError = {
  crateName: PackageName;
  message: string;
  // null for an error of the whole crate.
  place: SourcePlace | null;
};

// The compiler rejects the sources of the project, and will on each run.
export type SourcesRejected = {
  kind: 'sources-rejected';
  errors: [SourceError, ...SourceError[]];
};

// The run ended at its timeout, which says nothing about the sources. A proof answers its timeout per crate instead.
export type ProjectRunTimedOut = {
  kind: 'timed-out';
  timeoutSeconds: number;
};

// What stands behind the functions of a build. Each one counts once, so the others add up to total.
export type FunctionCounts = {
  total: number;
  proved: number;
  contractWithoutProof: number;
  withoutContract: number;
  // Of another language.
  foreign: number;
};

export type BuiltProgram = {
  name: ProgramName;
  // Absolute, below the work folder.
  filePath: string;
};

type BuildOutcomeBuilt = {
  kind: 'built';
  // Every program of the root; none for a library without one.
  programs: BuiltProgram[];
  // Of the build as a whole; null where the proof system did not say it in a form its adapter knows.
  functionCounts: FunctionCounts | null;
};

export type BuildOutcome = BuildOutcomeBuilt | SourcesRejected | ProjectRunTimedOut;

export type ContractType = {
  // As the source writes it; null where nothing is written, as for `&self`.
  written: string | null;
  // As the compiler takes it, with every alias and import followed.
  resolved: string;
};

export type ContractParameter = {
  // What a clause calls it; null for a pattern.
  name: string | null;
  // A clause reads a shared one as it is now, and a mutable one before and after the call.
  passing: 'value' | 'shared' | 'mutable' | 'pinned' | 'variadic';
  type: ContractType;
};

export type ContractClause = {
  // The keyword of Rattle it starts with, such as requires or ensures. A text, since a newer compiler can know more.
  keyword: string;
  name: string | null;
  // What stands between its braces, with what a macro filled in.
  text: string;
  // True for a clause on the raw memory a function takes and gives back, whose text is no fact about its arguments.
  isAboutRawMemory: boolean;
  // null for one inherited from a trait of another crate, in the project or outside it.
  place: SourcePlace | null;
};

// What a function promises, as its source says it. It says nothing about whether that is proved.
export type FunctionContract = {
  crateName: PackageName;
  // As the compiler names it, such as geometry::Point::scale; no other function of the project has it.
  path: string;
  place: SourcePlace;
  // Its text up to the first clause or the body.
  signature: string;
  parameters: ContractParameter[];
  resultType: ContractType;
  // With those it inherits from a trait.
  clauses: ContractClause[];
  // False where a clause it inherits could not be read, so clauses is not its whole contract.
  isComplete: boolean;
  // Whether its source marks it as always ending, with the default of its crate applied. A clause can still limit the
  // promise to a condition.
  isTotal: boolean;
  // Whether its source marks it as never panicking, with the same default and the same limit.
  isPanicFree: boolean;
  // Whether a proof takes its contract on trust, since its body is of another language.
  isAssumed: boolean;
  // Whether another crate can call it.
  isExported: boolean;
};

type ContractsOutcomeLoaded = {
  kind: 'loaded';
  // Of every crate of the project, in its order, and in the order of the source within one.
  functions: FunctionContract[];
};

export type ContractsOutcome = ContractsOutcomeLoaded | SourcesRejected | ProjectRunTimedOut;

export type SourceText = {
  language: SourceLanguage;
  // As the file holds it, so also what is no UTF-8.
  content: Uint8Array;
};

export type FormatRun = Pick<ProjectRun, 'toolchain' | 'workFolderPath' | 'reportLine'> & {
  sources: SourceText[];
};

export type SourceTextPlace = Pick<SourcePlace, 'line' | 'column'>;

type FormatAnswerFormatted = {
  kind: 'formatted';
  // The bytes of the source where its layout holds already.
  content: Uint8Array;
};

// The text is wrong, and will be on each run.
type FormatAnswerRejected = {
  kind: 'rejected';
  message: string;
  // null for a fault of the whole text, such as one that is no UTF-8.
  place: SourceTextPlace | null;
};

// The text may be right: the proof system lacks something to lay it out, such as a module whose operators it uses.
type FormatAnswerUnsupported = {
  kind: 'unsupported';
  message: string;
};

export type FormatAnswerUnformatted = FormatAnswerRejected | FormatAnswerUnsupported;

export type FormatAnswer = FormatAnswerFormatted | FormatAnswerUnformatted;

// An error is a fault of the machine or of the toolchain, and says nothing about the project.
export type ProofSystem = {
  identity: ProofSystemIdentity;
  // Every crate it accepts was proved as a part of a program, which says more than a library proved alone: where the
  // root is a library without a program, the proof system puts one above it itself. The answer of the root covers its
  // programs, so what refuses one of them refuses the root, at a place such as bins/serve/src/main.rt.
  proveProject: (run: ProofRun) => Promise<BellResult<ProofOutcome>>;
  // The same proof, for the author of the proofs. It also looks for the values that break an open goal, which takes
  // longer, answers each open goal with what is known of it, and names no programs.
  proveProjectInDetail: (run: ProofRun) => Promise<BellResult<DetailedProofOutcome>>;
  // Builds without a proof, in either mode.
  buildProject: (run: BuildRun) => Promise<BellResult<BuildOutcome>>;
  loadContracts: (run: ProjectRun) => Promise<BellResult<ContractsOutcome>>;
  // Answers one per source, in their order, and changes no file but those of the work folder. A toolchain with its proof
  // kit lays out more sources than one without.
  formatSources: (run: FormatRun) => Promise<BellResult<FormatAnswer[]>>;
};

// What a check asks of the proof system.
export type ProjectProver = Pick<ProofSystem, 'proveProject'>;
