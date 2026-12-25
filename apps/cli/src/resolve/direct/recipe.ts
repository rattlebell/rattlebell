import type { RattleRevision } from '@rattlebell/contract/toolchains';

// The place of the call table among the libraries of the logic: Bazel generates its sources, so no tree holds them.
export const CALL_TABLE_LIBRARY_NAME = 'RattleCallTable';

export type LogicLibrary = {
  name: string;
  // Relative to the folder of the Rattle tree; null for the call table, whose sources the direct kit holds.
  sourceFolderPath: string | null;
};

export type LibraryCrate = {
  name: string;
  // In the order of the deps of its rule, which the compiler gets its interfaces in.
  dependencyNames: string[];
};

// What the rules of one commit of Rattle say beside the crates of a project. A tree of another commit may say
// something else, so the direct route runs for no commit without a recipe of its own.
export type DirectRecipe = {
  // What the proofs of a crate may import, each library after those it imports.
  logic: LogicLibrary[];
  // What the verdict of a program reads: the logic and the proofs about Linux.
  linuxLogic: LogicLibrary[];
  // Each after its dependencies.
  libraryCrates: LibraryCrate[];
  // The files and folders of the proof kit that decide what Bazel builds for a project, beside its recorded results.
  treePaths: string[];
  // The SHA-256 over those and over the names of the recorded results, as computeTreeDigest sums them. A recorded result
  // is named by the hash of all its step reads, so in a tree that differs Bazel may find none and accept nothing.
  treeSha256: string;
};

const logic: LogicLibrary[] = [
  { name: 'std', sourceFolderPath: 'antt/lib/src' },
  { name: 'native', sourceFolderPath: 'antt/lib/native/src' },
  { name: 'collections', sourceFolderPath: 'antt/port/collections/src' },
  { name: 'seplogic', sourceFolderPath: 'antt/port/seplogic/src' },
  { name: 'RattleIntegers', sourceFolderPath: 'logic/semantics/integers/src' },
  { name: 'RattleTrees', sourceFolderPath: 'logic/semantics/trees/src' },
  { name: 'RattleIeee', sourceFolderPath: 'logic/semantics/ieee/src' },
  { name: 'RattleLanguage', sourceFolderPath: 'logic/semantics/language/src' },
  { name: 'RattleTypeCheck', sourceFolderPath: 'logic/guarantees/typecheck/src' },
  { name: 'RattleMemory', sourceFolderPath: 'logic/semantics/memory/src' },
  { name: 'RattleDenotation', sourceFolderPath: 'logic/semantics/denotation/src' },
  { name: 'RattleMachine', sourceFolderPath: 'logic/semantics/machine/src' },
  { name: 'RattleGuarantees', sourceFolderPath: 'logic/guarantees/src' },
  { name: 'RattleLinuxInputs', sourceFolderPath: 'logic/linux/inputs/src' },
  { name: 'RattleAssembly', sourceFolderPath: 'logic/assembly/src' },
  { name: 'RattleRoutines', sourceFolderPath: 'logic/routines/src' },
  { name: CALL_TABLE_LIBRARY_NAME, sourceFolderPath: null },
  { name: 'RattleLinux', sourceFolderPath: 'logic/linux/calls/src' },
  { name: 'RattleAssertions', sourceFolderPath: 'logic/assertions/src' },
  { name: 'RattleTriples', sourceFolderPath: 'logic/triples/src' },
  { name: 'RattleOwnership', sourceFolderPath: 'logic/ownership/src' },
  { name: 'RattleSpecs', sourceFolderPath: 'logic/specs/src' },
  { name: 'RattleLinuxSignatures', sourceFolderPath: 'logic/linux/signatures/src' },
  { name: 'RattleDescriptions', sourceFolderPath: 'logic/descriptions/src' },
  { name: 'RattleGenerated', sourceFolderPath: 'logic/generated/src' },
  { name: 'RattleSep', sourceFolderPath: 'logic/sep/src' },
  { name: 'RattleTypes', sourceFolderPath: 'logic/types/src' },
  { name: 'RattleContracts', sourceFolderPath: 'logic/contracts/src' },
  { name: 'RattleStatements', sourceFolderPath: 'logic/statements/src' },
  { name: 'RattleCoroutines', sourceFolderPath: 'logic/coroutines/src' },
  { name: 'RattleTyping', sourceFolderPath: 'logic/typing/src' },
  { name: 'RattleFutures', sourceFolderPath: 'logic/futures/src' },
  { name: 'RattleGlue', sourceFolderPath: 'logic/glue/src' },
  { name: 'reals', sourceFolderPath: 'antt/lib/reals/src' },
  { name: 'RattleFloats', sourceFolderPath: 'logic/floats/src' },
  { name: 'RattleForeign', sourceFolderPath: 'logic/foreign/src' },
  { name: 'RattleSwapping', sourceFolderPath: 'logic/swapping/src' },
  { name: 'text', sourceFolderPath: 'antt/lib/native-text/src' },
  { name: 'RattleChecker', sourceFolderPath: 'logic/checker/src' },
  { name: 'RattleLinuxDescriptors', sourceFolderPath: 'logic/linux/descriptors/src' },
  { name: 'RattleReordering', sourceFolderPath: 'logic/reordering/src' },
];

// Read from bazel/BUILD.bazel and library/*/BUILD.bazel of the commit.
const recipe3237c14: DirectRecipe = {
  logic: logic,
  linuxLogic: [...logic, { name: 'RattleLinuxHost', sourceFolderPath: 'logic/linux/host/src' }],
  libraryCrates: [
    { name: 'core', dependencyNames: [] },
    { name: 'os', dependencyNames: ['core'] },
    { name: 'access', dependencyNames: ['core', 'os'] },
    { name: 'global', dependencyNames: ['core'] },
    { name: 'alloc', dependencyNames: ['core', 'global'] },
    { name: 'heap', dependencyNames: ['core', 'access', 'os'] },
    { name: 'std', dependencyNames: ['core', 'access', 'alloc', 'global', 'heap', 'os'] },
  ],
  treePaths: [
    '.bazelrc',
    '.bazelversion',
    'BUILD.bazel',
    'MODULE.bazel',
    'MODULE.bazel.lock',
    'REPO.bazel',
    'antt',
    'bazel',
    'build/rattle',
    'library/access',
    'library/alloc',
    'library/core',
    'library/global',
    'library/heap',
    'library/os',
    'library/std',
    'logic',
    'x86-model',
  ],
  treeSha256: 'b3975fc4423fbbe51e38dca1334c4d93e1041a7fd330b816f189753eec3af267',
};

const recipes: Record<string, DirectRecipe> = {
  '3237c1496bb7566637d2bacf51c67d8c984d4e56': recipe3237c14,
};

export const findDirectRecipe = (rattle: RattleRevision): DirectRecipe | null =>
{
  return Object.hasOwn(recipes, rattle) ? recipes[rattle] ?? null : null;
};
