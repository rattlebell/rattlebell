// The features whose form in rattlebell.json or rattlebell.lock is laid down, and whether this bell acts on it. The
// change that makes bell act on a feature sets its line to true, and nothing else switches the form on: until then bell
// refuses it by name, the types do not hold it, and the JSON Schema does not offer it. The table stands alone in its
// file, so a spec can put another one in its place.
export const featureSupport = {
  devDependencies: false,
  gitDependencies: false,
  trustBudget: false,
  capabilityLock: false,
} as const;

export type Feature = keyof typeof featureSupport;
