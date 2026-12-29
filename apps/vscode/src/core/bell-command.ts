// Each is the command rattlebell.<kind> of package.json.
export const bellCommandKinds = ['install', 'add', 'outdated'] as const;

export type BellCommandKind = (typeof bellCommandKinds)[number];

type BellCommandAdd = {
  kind: 'add';
  // As the user typed it, such as @acme/http or acme__http@^1.0.0.
  packageText: string;
};

type BellCommandPlain = {
  kind: Exclude<BellCommandKind, 'add'>;
};

export type BellCommand = BellCommandAdd | BellCommandPlain;
