// Each is the command rattlebell.<kind> of package.json.
export const bellCommandKinds = ['install', 'add', 'outdated', 'tree', 'why'] as const;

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
