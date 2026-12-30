// Each is the command rattlebell.<kind> of package.json.
export const bellCommandKinds = ['install', 'add', 'outdated', 'tree', 'why'] as const;

// Separate from the tasks the palette commands start in the folder of an open file.
export const PROJECT_TASK_TYPE = 'rattlebell-project';

export const LINT_PROJECTS_COMMAND = 'rattlebell.lintProjects';

export const DISCOVER_TESTS_COMMAND = 'rattlebell.discoverTests';

export type BellCommandKind = (typeof bellCommandKinds)[number];

type BellCommandPackage = {
  kind: 'add' | 'why';
  // A name such as @acme/http, or for add also a range such as acme__http@^1.0.0.
  packageText: string;
};

type BellCommandPlain = {
  kind: Exclude<BellCommandKind, BellCommandPackage['kind']>;
};

export type BellCommand = BellCommandPackage | BellCommandPlain;
