import { z } from 'zod';

import type { ProgramName } from './names.ts';

import { archivePathSchema } from './archive-paths.ts';
import { buildBoundedListSchema } from './bounded-collections.ts';
import { compilerIdentitySchema, compilerTargetSchema, knownCompilerMarkerSchema } from './compilers.ts';
import { buildClosedSchema, buildKnownKindSchema, buildKnownListSchema } from './known-values.ts';
import {
  CHECK_GOAL_MAX_COUNT,
  CHECK_SOURCE_MESSAGE_MAX_LENGTH,
  PACKAGE_PROGRAM_MAX_BYTES,
  PACKAGE_PROGRAM_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
} from './limits.ts';
import { listedArchiveSchema, toolchainIntegritiesSchema } from './listed-toolchains.ts';
import { packageNameSchema, programNameSchema } from './names.ts';
import { hasUniqueNames } from './unique-texts.ts';
import { versionIdentitySchema } from './version-identity.ts';
import { integritySchema, sizedIntegritySchema, versionSchema } from './versions.ts';

// The platform checks each published version itself, in a fresh task per check, by a proof with one compiler. It reads
// apart from the proof a publisher declares, which nobody verifies. A version has at most one check per compiler: a
// retry after a timeout and a run with newer versions below are the same check.

// pending is a check that is queued or runs. Closed: a released bell drops an entry whose state it does not know, so a
// new fact adds a cause, never a state.
export const checkStates = ['pending', 'accepted', 'refused', 'undecided', 'uncheckable'] as const;

export const checkStateSchema = z.enum(checkStates);

export type CheckState = z.infer<typeof checkStateSchema>;

// What a version can be for a reader without a pin. not-checked: the registry lists no check of it with a compiler of
// the default distribution, and none is to come unless somebody asks. Closed, since a released bell refuses a value it
// does not know.
export const versionCheckStateSchema = z.enum([...checkStates, 'not-checked']);

export type VersionCheckState = z.infer<typeof versionCheckStateSchema>;

// Where a goal or an error stands in the sources of a package.
export const sourcePlaceSchema = z.object({
  path: archivePathSchema,
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});

export type SourcePlace = z.infer<typeof sourcePlaceSchema>;

// Every package below a version, not only its direct dependencies, each with its exact version.
export const dependencyCombinationSchema = z.record(packageNameSchema, versionSchema);

export type DependencyCombination = z.infer<typeof dependencyCombinationSchema>;

// JSON escapes a control character or a lone surrogate in six bytes, so without both a full list of names keeps within
// PLATFORM_CHECK_RESULT_MAX_BYTES.
export const reportedNameRefusedCharacters = /[\p{Cc}\p{Cs}]/gu;

// A function or a setting as the proof system names it.
const reportedNameSchema = z.string()
  .min(1)
  .max(PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH)
  .refine((name) => name.search(reportedNameRefusedCharacters) === -1, 'holds a character a name refuses');

const reportedNamesSchema = buildBoundedListSchema(PLATFORM_CHECK_ASSUMPTION_MAX_COUNT, z.array(reportedNameSchema));

export const unprovedGoalSchema = z.object({
  place: sourcePlaceSchema,
  functionName: reportedNameSchema,
  // What the goal says, as the proof system prints it.
  message: z.string().min(1).max(PLATFORM_CHECK_GOAL_MAX_LENGTH),
});

export type UnprovedGoal = z.infer<typeof unprovedGoalSchema>;

// What a proof takes on trust: the contracts of functions of another language.
export const assumedFunctionsSchema = z.object({
  functionNames: reportedNamesSchema,
  // False where there may be more than the names: the proof system could not read every place, or a bound cut them.
  isComplete: z.boolean(),
});

export type AssumedFunctions = z.infer<typeof assumedFunctionsSchema>;

// Each cause is a union on kind, so a new kind joins at the end: a released bell reads it as null.

const acceptedCauseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('proved'), assumed: assumedFunctionsSchema }),
]);

const buildRefusedCauseSchema = <TGoal extends z.ZodType<UnprovedGoal>>(goal: TGoal) =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('goals-unproved'),
      // The first ones, in the order of the proof system. A checker lists fewer where the result document would grow past
      // its bound.
      goals: buildBoundedListSchema(CHECK_GOAL_MAX_COUNT, z.array(goal).min(1)),
      // Only the local and checker schemas refuse a lower count. A released bell still reads an older run.
      goalCount: z.number().int().positive(),
    }),
    // The compiler rejects a file of the package, and will on each run.
    z.object({
      kind: z.literal('source-rejected'),
      message: z.string().min(1).max(CHECK_SOURCE_MESSAGE_MAX_LENGTH),
      // null for an error of the whole package.
      place: sourcePlaceSchema.nullable(),
    }),
    // A package below was refused itself.
    z.object({ kind: z.literal('dependency-refused'), ...versionIdentitySchema.shape }),
  ]);

const undecidedCauseSchema = z.discriminatedUnion('kind', [
  // The timeout of the last attempt.
  z.object({ kind: z.literal('timed-out'), timeoutSeconds: z.number().int().positive() }),
  // The proof system ended without a verdict, which says nothing about the package.
  z.object({ kind: z.literal('no-verdict'), message: z.string().min(1).max(CHECK_SOURCE_MESSAGE_MAX_LENGTH) }),
  // The run ended at another package of the project, before it decided this one.
  z.object({ kind: z.literal('not-reached') }),
]);

const uncheckableCauseSchema = z.discriminatedUnion('kind', [
  // The package asks for something no proof system checks, such as an axiom or an unproved module.
  z.object({
    kind: z.literal('setting-unsupported'),
    settings: reportedNamesSchema.refine((settings) => settings.length > 0, 'names no setting'),
  }),
  // A program calls functions of another language; empty where the proof system does not name them.
  z.object({ kind: z.literal('foreign-call'), functionNames: reportedNamesSchema }),
  // A package below is uncheckable itself.
  z.object({ kind: z.literal('dependency-uncheckable'), ...versionIdentitySchema.shape }),
]);

// A proof attempt and a verdict use the same answers. A proof attempt adds details to the listed goals.
export const buildProofAnswerSchema = <TGoal extends z.ZodType<UnprovedGoal>>(goal: TGoal) =>
{
  const countedRefusedCauseSchema = buildRefusedCauseSchema(goal).refine(
    (cause) => cause.kind !== 'goals-unproved' || cause.goalCount >= cause.goals.length,
    { path: ['goalCount'], message: 'is below the number of goals listed' },
  );

  return z.discriminatedUnion('state', [
    z.object({ state: z.literal('accepted'), cause: acceptedCauseSchema }),
    z.object({ state: z.literal('refused'), cause: countedRefusedCauseSchema }),
    z.object({ state: z.literal('undecided'), cause: undecidedCauseSchema }),
    // The proof system cannot judge the package, which is no fault found in it. It installs only as an unsafe dependency.
    z.object({ state: z.literal('uncheckable'), cause: uncheckableCauseSchema }),
  ]);
};

// The answer to one check with its whole cause, as a proof system gives it and a checker writes it.
export const checkAnswerSchema = buildProofAnswerSchema(unprovedGoalSchema);

export type CheckAnswer = z.infer<typeof checkAnswerSchema>;

// The proof bell can report beside the tests of the same sources.
export const projectProofSchema = z.object({
  provedBy: z.enum(['bell check', 'bell prove']),
  packages: z.array(versionIdentitySchema.extend({ answer: checkAnswerSchema })),
});

// The answer as a run names it. Its cause is null for a kind this reader does not know, and where the registry writes
// null itself: on a check from before proof systems, whose causes have no form here.
const listedCheckAnswerSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('accepted'), cause: buildKnownKindSchema(acceptedCauseSchema) }),
  z.object({ state: z.literal('refused'), cause: buildKnownKindSchema(buildRefusedCauseSchema(unprovedGoalSchema)) }),
  z.object({ state: z.literal('undecided'), cause: buildKnownKindSchema(undecidedCauseSchema) }),
  z.object({ state: z.literal('uncheckable'), cause: buildKnownKindSchema(uncheckableCauseSchema) }),
]);

export type ListedCheckAnswer = z.infer<typeof listedCheckAnswerSchema>;

export const proofSystemIdentitySchema = z.object({
  // As the adapter of the proof system names it; no reader branches on it.
  name: z.string().min(1),
  // It rises only when what accepted means changes.
  methodVersion: z.number().int().positive(),
});

export type ProofSystemIdentity = z.infer<typeof proofSystemIdentitySchema>;

// What an answer was made with beside its compiler. A proof needs the proof kit, so its hash is never missing here.
export const checkProvenanceSchema = toolchainIntegritiesSchema.extend({
  proofKitIntegrity: integritySchema,
  proofSystem: proofSystemIdentitySchema,
  bellVersion: versionSchema,
});

export type CheckProvenance = z.infer<typeof checkProvenanceSchema>;

export const checkIdentitySchema = versionIdentitySchema.extend({ compiler: compilerIdentitySchema });

export type CheckIdentity = z.infer<typeof checkIdentitySchema>;

const checkRunFieldsSchema = checkIdentitySchema.extend({ queuedAt: z.iso.datetime() });

const queuedCheckRunSchema = checkRunFieldsSchema.extend({ progress: z.literal('queued') });

export const runningCheckRunSchema = checkRunFieldsSchema.extend({
  progress: z.literal('running'),
  startedAt: z.iso.datetime(),
  // The versions the proof uses, fixed when the check starts.
  dependencies: dependencyCombinationSchema,
});

// The digest of the image a check ran in, which the registry alone knows.
export const checkerImageSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/u);

const finishedCheckRunSchema = checkRunFieldsSchema.extend({
  progress: z.literal('finished'),
  finishedAt: z.iso.datetime(),
  dependencies: dependencyCombinationSchema,
  answer: listedCheckAnswerSchema,
  // null on a check from before proof systems.
  provenance: checkProvenanceSchema.nullable(),
  // null where the registry recorded none.
  checkerImage: checkerImageSchema.nullable(),
});

// The latest run of one check, which the route getCheckRun answers. A check runs again once a newer version below is
// accepted, so the run can be queued or refused while the package document says accepted.
export const checkRunSchema = z.discriminatedUnion('progress', [
  queuedCheckRunSchema,
  runningCheckRunSchema,
  finishedCheckRunSchema,
]);

export type CheckRun = z.infer<typeof checkRunSchema>;

const knownAnswerMarkerSchema = z.object({ state: checkStateSchema.exclude(['pending']) });

export const latestChecksSchema = z.object({
  // The first check of each published version, the latest finishedAt of firstRun first. An unpublished version is
  // absent; a yanked one stays.
  finished: buildKnownListSchema({
    entry: z.object({
      // The run that finished first over all compilers of the version. No later run replaces it, so a wave of renewals
      // moves no entry.
      firstRun: finishedCheckRunSchema,
      // What getVersionCheckState of package-document.ts gives now for the version, which can differ from firstRun.
      versionCheckState: versionCheckStateSchema,
    }),
    marker: z.object({
      firstRun: z.object({ compiler: knownCompilerMarkerSchema, answer: knownAnswerMarkerSchema }),
    }),
  }),
  // The latest startedAt first, one entry per version and compiler, a renewal included. A version can stand in finished
  // too.
  running: buildKnownListSchema({
    entry: runningCheckRunSchema,
    marker: z.object({ compiler: knownCompilerMarkerSchema }),
  }),
});

export type LatestChecks = z.infer<typeof latestChecksSchema>;

export const checkedProgramSchema = z.object({
  name: programNameSchema,
  integrity: integritySchema,
  sizeBytes: z.number().int().positive().max(PACKAGE_PROGRAM_MAX_BYTES),
});

export type CheckedProgram = z.infer<typeof checkedProgramSchema>;

// The answer of a checker to one check, which it writes once to the results bucket and the registry reads; at most
// PLATFORM_CHECK_RESULT_MAX_BYTES. Closed, since the registry stores what stands here: it learns a new field before a
// checker writes one.
export const checkResultDocumentSchema = buildClosedSchema(
  checkIdentitySchema.extend({
    formatVersion: z.literal(2),
    provenance: checkProvenanceSchema,
    answer: checkAnswerSchema,
    // The proved programs of an accepted version whose files the checker saved beside this document, each at the key of
    // buildPlatformCheckProgramKey. Absent where it saved none.
    programs: z.array(checkedProgramSchema).min(1).max(PACKAGE_PROGRAM_MAX_COUNT).optional(),
    // The other proved programs of the version, whose files the checker could not save, such as one above
    // PACKAGE_PROGRAM_MAX_BYTES. Absent where it saved each.
    unsavedPrograms: z.array(programNameSchema).min(1).max(PACKAGE_PROGRAM_MAX_COUNT).optional(),
    // The document of the artifact entry of an accepted version, at the key of buildPlatformCheckArtifactEntryKey. The
    // checker saves every file of the entry before it. Absent where it saved none.
    artifactEntry: sizedIntegritySchema.optional(),
  }),
).superRefine((document, context) =>
{
  if (document.artifactEntry !== undefined && document.answer.state !== 'accepted')
  {
    context.addIssue('an artifact entry stands beside an answer that is not accepted');
  }

  const programs = [
    ...document.programs ?? [],
    ...(document.unsavedPrograms ?? []).map((name) => ({ name: name })),
  ];

  if (programs.length > 0 && document.answer.state !== 'accepted')
  {
    context.addIssue('programs stand beside an answer that is not accepted');
  }

  if (!hasUniqueNames(programs))
  {
    context.addIssue('two programs have one name');
  }
});

export type CheckResultDocument = z.infer<typeof checkResultDocumentSchema>;

// The UserId STS answers for the role session of a checker task, such as `AROA…:<task id>`. It names the folder of the
// result and its programs, so the policy of the task role grants the write into that one folder through the variable
// aws:userid.
export const platformCheckCallerIdSchema = z.string()
  .regex(/^[\w+=,.@:-]+$/u)
  .brand<'PlatformCheckCallerId'>();

export type PlatformCheckCallerId = z.infer<typeof platformCheckCallerIdSchema>;

// The folder of the results bucket that the registry gives a checker task, one or more segments with no slash at either
// end.
export const platformCheckResultFolderSchema = z.string()
  .regex(/^[\w.=-]+(?:\/[\w.=-]+)*$/u)
  .brand<'PlatformCheckResultFolder'>();

export type PlatformCheckResultFolder = z.infer<typeof platformCheckResultFolderSchema>;

// What names the one folder of the results bucket a checker task writes to.
export type PlatformCheckTask = {
  resultFolder: PlatformCheckResultFolder;
  callerId: PlatformCheckCallerId;
};

export const buildPlatformCheckObjectKey = (task: PlatformCheckTask, path: string): string =>
{
  return `${task.resultFolder}/${task.callerId}/${path}`;
};

// The key of the result document of one checker task in the results bucket.
export const buildPlatformCheckResultKey = (task: PlatformCheckTask): string =>
{
  return buildPlatformCheckObjectKey(task, 'result.json');
};

// The key of one proved program beside that document.
export const buildPlatformCheckProgramKey = (params: PlatformCheckTask & { programName: ProgramName; }): string =>
{
  return buildPlatformCheckObjectKey(params, `programs/${params.programName}`);
};

// A path below the origin of the registry, never one that names another host. A query may follow it. A released bell
// refuses the whole document for any other form.
const registryPathSchema = z.string().regex(/^\/(?!\/)[\w./@+~%-]*(?:\?[\w./@+~%=&-]*)?$/u);

// Why the registry serves no file of a proved program. The package it names is the one of the program or one below it.
export const withheldProgramCauseSchema = z.discriminatedUnion('kind', [
  // The license, an SPDX expression, does not by itself let the registry pass on a program built from the package.
  z.object({ kind: z.literal('license-not-open'), ...versionIdentitySchema.shape, license: z.string() }),
  // The package carries no license text that the registry can pass on with the program.
  z.object({ kind: z.literal('license-text-missing'), ...versionIdentitySchema.shape }),
  // The registry took the file back; the version stays published.
  z.object({ kind: z.literal('blocked'), message: z.string().min(1) }),
  // The registry holds no file of the bytes the proof ended with, such as one the checker could not save.
  z.object({ kind: z.literal('file-missing') }),
]);

export type WithheldProgramCause = z.infer<typeof withheldProgramCauseSchema>;

const listedProgramFieldsSchema = z.object({
  name: programNameSchema,
  // The machine the program runs on.
  target: compilerTargetSchema,
});

const servedProgramSchema = listedProgramFieldsSchema.extend({
  state: z.literal('served'),
  // Of the file. Without the bound of checkedProgramSchema, since a released bell would refuse the whole document once
  // it rises.
  ...listedArchiveSchema.shape,
  // Where the file is. A reader takes it from here and never builds it, so the registry can move a file.
  path: registryPathSchema,
  // The license texts of everything the program is built from, as one text.
  licensesPath: registryPathSchema,
});

export type ServedProgram = z.infer<typeof servedProgramSchema>;

const withheldProgramSchema = listedProgramFieldsSchema.extend({
  state: z.literal('withheld'),
  // null for a kind this reader does not know.
  cause: buildKnownKindSchema(withheldProgramCauseSchema),
});

// Closed: a released bell drops a program whose state it does not know, and could take another one for the only program
// of the version. So a new reason to serve no file adds a cause, never a state.
export const listedProgramSchema = z.discriminatedUnion('state', [servedProgramSchema, withheldProgramSchema]);

export type ListedProgram = z.infer<typeof listedProgramSchema>;

// The programs of a version from its proof with one combination. Another combination gives other files.
export const programSetSchema = z.object({
  // One of acceptedCombinations.
  dependencies: dependencyCombinationSchema,
  // Every program the proof ended with, by name, once per target, without the ones whose target or state this reader
  // does not know.
  programs: buildKnownListSchema({
    entry: listedProgramSchema,
    marker: z.object({
      target: compilerTargetSchema,
      state: z.enum(listedProgramSchema.options.map((option) => option.shape.state.value)),
    }),
  }),
});

export type ProgramSet = z.infer<typeof programSetSchema>;

// A check as the package document lists it beside its version; the detail stays on its route.
export const packageCheckSchema = z.discriminatedUnion('state', [
  z.object({
    compiler: compilerIdentitySchema,
    state: z.literal('accepted'),
    // The version counts as accepted with each of these, listed in no order; the registry alone knows why one counts.
    // [{}] says accepted without a dependency, and [] that the registry holds no combination of an old check.
    acceptedCombinations: z.array(dependencyCombinationSchema),
    // Of the run that accepted the version, never of a later one. Absent where the registry holds none.
    proofSystem: proofSystemIdentitySchema.optional(),
    // At most one per combination; a reader finds it by its dependencies, never by its place. A combination without one
    // has no program, or was proved before the registry kept them. Absent where no combination has one.
    programSets: z.array(programSetSchema).optional(),
  }),
  z.object({ compiler: compilerIdentitySchema, state: checkStateSchema.exclude(['accepted']) }),
]);

export type PackageCheck = z.infer<typeof packageCheckSchema>;

export const knownPackageCheckMarkerSchema = z.object({
  compiler: knownCompilerMarkerSchema,
  state: checkStateSchema,
});
