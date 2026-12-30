import type { ReadableFunction } from '@rattlebell/contract/capabilities';
import type {
  CheckAnswer,
  CheckProvenance,
  ProofSystemIdentity,
  SourcePlace,
  UnprovedGoal,
} from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { OfferedFunction, OfferedType } from '@rattlebell/contract/contracts-document';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import type { ProofDeclaration } from '@rattlebell/contract/manifest';
import type {
  InternalCrateFolderName,
  InternalCrateName,
  PackageName,
  ProgramName,
  TestFileName,
} from '@rattlebell/contract/names';
import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Integrity, Version } from '@rattlebell/contract/versions';

// What proves, builds, tests, reads, and formats a project, for bell, for the platform checker, and for any other
// program. It speaks in the terms of rattlebell alone: which tool stands behind it, how that one is called, and which
// files it wants is known to its adapter only.

// A crate of a package in a folder of its own, as that folder alone says it.
export type CrateFolder<TName> = {
  name: TName;
  // Relative to the package, such as crates/codec or bins/serve. Its sources stand below it.
  folderPath: string;
  // Relative to folderPath, such as src/main.rt.
  rootFilePath: string;
};

export type CrateUser = {
  // The internal crates of its own package that its sources name, each once and in the order of their names.
  usedCrateNames: InternalCrateName[];
};

// A program of a package beside its crate.
export type ProofProgram = CrateFolder<ProgramName> & CrateUser;

// A library inside a package, which no other package sees.
export type ProofInternalCrate = CrateFolder<InternalCrateName> & CrateUser;

// One package of a project, which is one crate of the same name with the internal crates beside it. The programs beside
// it stand with the project.
export type ProofCrate = CrateUser & {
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
  // Every one of the package, each after those it uses, also one that nothing uses.
  internalCrates: PackageEntries<ProofInternalCrate>;
  // What the package declares as unproved, each list empty where it declares none. A crate that declares one the proof
  // system does not check is answered uncheckable with the cause setting-unsupported, never refused for it.
  unprovedModules: ProofDeclaration['unprovedModules'];
  axioms: ProofDeclaration['axioms'];
};

// What the entries of one folder of a package are.
export type PackageEntries<TEntry> = {
  // In the order of their names; the internal crates of a package stand each after those it uses.
  found: TEntry[];
  // Why something in the folder is none, each a sentence without its full stop. A run on a package with one is rejected,
  // since what it left out in silence would read as proved, or as passed.
  faults: string[];
};

export type PackagePrograms = PackageEntries<ProofProgram>;

// The files of tests/, each a program of tests that sees only what the package exports.
export type PackageTestFiles = PackageEntries<TestFileName>;

export type ProofProject = {
  // One for each package, with its internal crates in it. Each stands after every package it depends on, so the last one
  // is the root.
  crates: ProofCrate[];
  // Of the root alone. Each may use what the root depends on, the internal crates of the root, and the root itself where
  // that is a library.
  programs: PackagePrograms;
};

// The packages of a project alone, for what asks nothing of the programs of its root.
export type ProjectCrates = Pick<ProofProject, 'crates'>;

// A toolchain as it stands unpacked on this machine, enough to build and to read contracts; one for a Mac builds alone.
export type UnpackedToolchain = {
  // A local compiler for a Mac has no archives the registry has checked.
  integrities: ToolchainIntegrities | null;
  compiler: CompilerIdentity;
  // Absolute. Every archive of the toolchain is unpacked into it.
  folderPath: string;
};

// One whose archives were compared with these integrities.
export type InstalledToolchain = UnpackedToolchain & {
  integrities: ToolchainIntegrities;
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
  // Whoever can write there can change an answer, so a program others rely on passes a new folder. A run of tests takes its
  // realpath, by which the tool names the files below it.
  workFolderPath: string;
  // null for a run without a bound.
  timeoutSeconds: number | null;
  // Takes each line a person may read while the run goes on, in no fixed form. A routine line says nothing the outcome
  // does not, so a program may leave it out; the proof system answers false for each line it does not know.
  reportLine: (line: string, isRoutine: boolean) => void;
  // Once it answers true, the proof system starts no further program. Left out by a caller that an interrupt simply ends.
  isInterrupted?: (() => boolean) | undefined;
};

// The part of a run that says which folders of this machine it works on.
export type RunFolders = {
  toolchain: UnpackedToolchain;
  workFolderPath: string;
};

export type ProofRun = ProjectRun & { toolchain: InstalledProofToolchain; };

// A build for development compiles fast; one for release takes longer, for a program that runs faster.
export type BuildMode = 'development' | 'release';

// Runs of both modes may share a work folder: each finds there what an earlier run of its own mode left.
export type BuildRun = Omit<ProjectRun, 'toolchain'> & {
  toolchain: UnpackedToolchain;
  mode: BuildMode;
  // The root programs to build, by their public names. Leave out for a build of the whole project.
  programNames?: readonly ProgramName[] | undefined;
};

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

// An error of the compiler in the sources of a project.
export type SourceError = {
  // The package, also for an error in one of its internal crates or programs.
  crateName: PackageName;
  message: string;
  // null for an error of the whole crate.
  place: SourcePlace | null;
};

// An unproved goal of a run, or an error of it.
export type ProofFinding = SourceError & {
  // Of the function a goal is of, as in SourceFunction; null for an error, which names none.
  proofName: string | null;
  // False where it leaves open whether the code is right: a goal whose proof ran into a limit, a limit or a bug of the
  // compiler, a fault of the machine, or code the proof system does not support.
  isRefusal: boolean;
};

export type ProofFindings = {
  entries: ProofFinding[];
  // False where the run found more than the entries hold, or ended before it could say.
  isComplete: boolean;
};

// Of the steps whose errors the compiler cut short, over the whole run. One error can hold several goals.
export type TruncatedErrors = {
  found: number;
  // Null where the compiler gave only the total.
  listed: number | null;
};

export type ProofOutcome = {
  // Every program of the root where the run accepted each crate, else none.
  programs: ProvedProgram[];
  // One per crate, in the order of the project. A run that ended without a verdict, or at its timeout, answers
  // undecided for every crate, also one it had found an open goal of; a run that ended at what it found in one crate
  // answers undecided with the cause not-reached for each crate it did not decide.
  crates: CrateAnswer[];
  // What the answers rest on, each on its own, where an answer holds the one cause that decides its crate.
  findings: ProofFindings;
  truncatedErrors?: TruncatedErrors;
  // The same for two runs whose proofs read the same: the sources, what each package declares, the compiler, and the
  // proof system. So the answers of the one hold for the other. It is of the copy the run worked on, which no edit
  // reaches. null for a run that read no source, which accepts no crate.
  proofInputDigest: Integrity | null;
};

export type DetailedProofOutcome = {
  // As in ProofOutcome.
  crates: CrateAnswer<DetailedAnswer>[];
  truncatedErrors?: TruncatedErrors;
  proofInputDigest: Integrity | null;
};

export type RejectedSourceError = SourceError & {
  // The internal crate that the source names and that is not in its reach; null for every other error, also for one that
  // only quotes such a name.
  unknownInternalCrateName: InternalCrateName | null;
};

// The compiler rejects the sources of the project, and will on each run.
export type SourcesRejected = {
  kind: 'sources-rejected';
  errors: [RejectedSourceError, ...RejectedSourceError[]];
};

// The run ended at its timeout, which says nothing about the sources. A proof answers its timeout per crate instead.
export type ProjectRunTimedOut = {
  kind: 'timed-out';
  timeoutSeconds: number;
};

// A run over the whole project that ended without the answer it was for.
export type ProjectRunUnanswered = SourcesRejected | ProjectRunTimedOut;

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
  // The programs built by this run, in the order requested. A library alone has none.
  programs: BuiltProgram[];
  // Of the build as a whole; null where the proof system did not say it in a form its adapter knows.
  functionCounts: FunctionCounts | null;
};

export type BuildOutcome = BuildOutcomeBuilt | ProjectRunUnanswered;

type TestTargetLibrary = {
  kind: 'library';
};

type TestTargetProgram = {
  kind: 'program';
  name: ProgramName;
};

type TestTargetFile = {
  kind: 'test-file';
  name: TestFileName;
};

type TestTargetDocumentation = {
  kind: 'documentation';
};

// Where a run looks for test functions: in the library of the root with its internal crates, in one of its programs, or
// in one file of tests/.
export type TestFunctionChoice = TestTargetLibrary | TestTargetProgram | TestTargetFile;

// The compiler runs the examples of the libraries and the test functions in separate commands.
export type TestTarget = TestFunctionChoice | TestTargetDocumentation;

export type TestFilter = {
  // null keeps every name. A full name and a selection of ignored tests alone apply to functions only.
  nameFilter: string | null;
  exact: boolean;
  ignored: 'exclude' | 'include' | 'only';
};

export type TestRun = Omit<ProjectRun, 'timeoutSeconds'> & TestFilter & {
  // Ask the compiler for the names alone, without running a function or an example.
  list: boolean;
  // Of the root.
  testFiles: PackageTestFiles;
  // null for every target the filter applies to.
  target: TestTarget | null;
};

// An adapter cuts neither the message nor printedText, so who shows them bounds them. The proof system itself may keep
// only the end of what a test printed.
export type TestFailure = SourceError & {
  // What the test printed beside its message and its place, neither of which is repeated here; empty for nothing. All it
  // printed where the message is not a part of that, as for a test that did not panic as expected.
  printedText: string;
};

// Nobody asks for one alone: a run of the library runs the tests of its internal crates too.
type TestAnswerTargetInternalCrate = {
  kind: 'internal-crate';
  name: InternalCrateFolderName;
};

// Where a test function stands, which an example in the docs is not.
export type TestFunctionTarget = TestFunctionChoice | TestAnswerTargetInternalCrate;

export type TestAnswerTarget = TestTarget | TestAnswerTargetInternalCrate;

type TestAnswerPassed = {
  target: TestAnswerTarget;
  name: string;
  outcome: 'passed';
};

type TestAnswerLeftOut = {
  target: TestAnswerTarget;
  name: string;
  outcome: 'left-out';
  // Why it did not run although its source does not leave it out, a sentence without its full stop; null for one its
  // source marks as ignored.
  reason: string | null;
};

type TestAnswerFailed = {
  target: TestAnswerTarget;
  name: string;
  outcome: 'failed';
  failure: TestFailure;
};

export type TestAnswer = TestAnswerPassed | TestAnswerLeftOut | TestAnswerFailed;

export type ListedTest = Pick<TestAnswer, 'target' | 'name'>;

export type TestOutcomeListed = {
  kind: 'listed';
  tests: ListedTest[];
};

export type TestOutcomeTested = {
  kind: 'tested';
  // Every one the run was asked for, also behind one that failed; none of a package below the root.
  tests: TestAnswer[];
  // As the one of ProofOutcome, so a proof with the same one proved the sources these tests tried.
  proofInputDigest: Integrity;
};

export type TestOutcome = TestOutcomeTested | TestOutcomeListed | SourcesRejected;

// What the root offers to another package, each list in the order of its sources; nothing for a root that is a program.
export type ContractsOutcomeLoaded = {
  kind: 'loaded';
  functions: OfferedFunction[];
  types: OfferedType[];
};

export type ContractsOutcome = ContractsOutcomeLoaded | ProjectRunUnanswered;

// What the compiler advises against in sources it takes.
export type SourceLint = {
  // As the compiler names it, such as unused_variables. A text, since a newer compiler can know more.
  name: string;
  // Whether it is about a contract, which then says less than it seems to, or about the code.
  subject: 'contract' | 'code';
  // error where the source denies the lint.
  level: 'warning' | 'error';
  message: string;
  // null where the compiler gives none beside the message.
  suggestion: string | null;
  // Within the root package, the programs beside its crate included; null where the compiler names a place outside it.
  place: SourcePlace | null;
};

// In bytes of the file, the end excluded.
export type SourceRange = {
  startByte: number;
  endByte: number;
};

// A function as its source has it, and nothing about whether its contract is proved.
export type SourceFunction = {
  // As the compiler names it, such as geometry::Point::scale; no other function of the project has it.
  path: string;
  // As a proof names it, such as Point-scale. The root and a program beside it can each have a function of the same one.
  proofName: string;
  place: SourcePlace;
  // Where its body stands in the file of place, with the braces; null where the source holds none, as for a method a
  // trait only requires, one a macro wrote, or a function of another language.
  body: SourceRange | null;
  isConst: boolean;
  // As the compiler takes it, with every alias and import followed; `()` where the source writes none.
  resultType: string;
  // Whether it has a clause, its own or one it inherits from a trait. True too where one it inherits could not be read.
  hasContract: boolean;
};

export type LintOutcomeLinted = {
  kind: 'linted';
  // Those of the contracts first, and within each subject those of the crate of the root before those of its programs.
  lints: SourceLint[];
};

export type LintOutcome = LintOutcomeLinted | ProjectRunUnanswered;

type FunctionsOutcomeLoaded = {
  kind: 'loaded';
  // Of every crate of the root package, in the order of its sources.
  functions: SourceFunction[];
};

export type FunctionsOutcome = FunctionsOutcomeLoaded | ProjectRunUnanswered;

// What a function of any crate of a project may do, as its source says it. It says nothing about whether that is proved.
export type CrateFunction = ReadableFunction & {
  // The package, also for a function of one of its internal crates or programs.
  crateName: PackageName;
};

type CrateFunctionsOutcomeLoaded = {
  kind: 'loaded';
  // Of every crate of the project, in its order, and in the order of the source within one.
  functions: CrateFunction[];
  // As the one of ProofOutcome, so a proof with the same one proved the sources these functions stand in.
  proofInputDigest: Integrity;
};

export type CrateFunctionsOutcome = CrateFunctionsOutcomeLoaded | ProjectRunUnanswered;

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
  // Runs or lists the tests of the root and proves nothing. A run starts code of the project and the packages below
  // it. An error for a compiler that runs no tests, before anything starts.
  testProject: (run: TestRun) => Promise<BellResult<TestOutcome>>;
  loadContracts: (run: ProjectRun) => Promise<BellResult<ContractsOutcome>>;
  // Every function of every crate of the root package, with where its body stands, and none of a dependency.
  loadFunctions: (run: ProjectRun) => Promise<BellResult<FunctionsOutcome>>;
  // Every function of every crate of the project, public or private, with what it may do.
  loadCrateFunctions: (run: ProjectRun) => Promise<BellResult<CrateFunctionsOutcome>>;
  // Answers one per source, in their order, and changes no file but those of the work folder. A toolchain with its proof
  // kit lays out more sources than one without.
  formatSources: (run: FormatRun) => Promise<BellResult<FormatAnswer[]>>;
  // Every lint of every crate of the root package, and none of a dependency. A run that could not read them all is an
  // error, never an answer with a part of them.
  lintProject: (run: ProofRun) => Promise<BellResult<LintOutcome>>;
};

// What a check asks of the proof system.
export type ProjectProver = Pick<ProofSystem, 'proveProject'>;
