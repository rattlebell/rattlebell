// Each is the command rattlebell.<kind> of package.json.
export const bellCommandKinds = ['install', 'add', 'outdated', 'tree', 'dependents', 'why'] as const;

// Separate from the tasks the palette commands start in the folder of an open file.
export const PROJECT_TASK_TYPE = 'rattlebell-project';

// A check and an attempt replace one another's findings. The other commands each have their own.
export const problemCommands = [
  { id: 'rattlebell.checkSources', command: 'build --check', collection: 'sources' },
  { id: 'rattlebell.lintProjects', command: 'lint', collection: 'lint' },
  { id: 'rattlebell.contractCoverage', command: 'docs --contract-coverage', collection: 'coverage' },
  { id: 'rattlebell.strengthProjects', command: 'strength', collection: 'strength' },
  { id: 'rattlebell.mutateProjects', command: 'mutate', collection: 'mutation' },
  { id: 'rattlebell.checkProjects', command: 'check', collection: 'proof' },
  { id: 'rattlebell.proveProjects', command: 'prove', collection: 'proof' },
] as const;

export type ProblemCommand = (typeof problemCommands)[number];

export const FORMAT_DOCUMENT_COMMAND = 'rattlebell.formatDocument';

// The findings of rattlebell.mutateProjects, for the open file alone.
export const MUTATE_FILE_COMMAND = 'rattlebell.mutateFile';

export const DISCOVER_TESTS_COMMAND = 'rattlebell.discoverTests';

export type BellCommandKind = (typeof bellCommandKinds)[number];

type BellCommandPackage = {
  kind: 'add' | 'dependents' | 'why';
  // A name such as @acme/http, or for add also a range such as acme__http@^1.0.0.
  packageText: string;
};

type BellCommandPlain = {
  kind: Exclude<BellCommandKind, BellCommandPackage['kind']>;
};

export type BellCommand = BellCommandPackage | BellCommandPlain;
