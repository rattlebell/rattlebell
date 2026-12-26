import type { CheckAnswer, CheckProvenance, ProofSystemIdentity, SourcePlace } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import type { ProofDeclaration } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

// What proves, builds, and reads a project, for bell, for the platform checker, and for any other program. It speaks in
// the terms of rattlebell alone: which tool stands behind it, how that one is called, and which files it wants is known
// to its adapter only.

// One package of a project; a package is one crate of the same name.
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

export type ProofProject = {
  // Each crate after every crate it depends on, so the last one is the root.
  crates: ProofCrate[];
};

// A toolchain as it stands unpacked on this machine, enough to build and to read contracts.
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

export type CrateAnswer = {
  name: PackageName;
  version: Version;
  // Whole, within the limits of the contract, and with the causes that come from a crate below filled in.
  answer: CheckAnswer;
};

export type ProofOutcome = {
  // One per crate, in the order of the project. A run that ended without a verdict, or at its timeout, answers
  // undecided for every crate, also one it had found an open goal of; a run that ended at what it found in one crate
  // answers undecided with the cause not-reached for each crate it did not decide.
  crates: CrateAnswer[];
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

type BuildOutcomeBuilt = {
  kind: 'built';
  // Absolute, below the work folder; null where the root is a library.
  programFilePath: string | null;
  // null where the proof system did not say it in a form its adapter knows.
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

// An error is a fault of the machine or of the toolchain, and says nothing about the project.
export type ProofSystem = {
  identity: ProofSystemIdentity;
  // Every crate it accepts was proved as a part of a program, which says more than a library proved alone: where the
  // root is a library, the proof system puts a program above it itself.
  proveProject: (run: ProofRun) => Promise<BellResult<ProofOutcome>>;
  // Builds without a proof.
  buildProject: (run: ProjectRun) => Promise<BellResult<BuildOutcome>>;
  loadContracts: (run: ProjectRun) => Promise<BellResult<ContractsOutcome>>;
};
