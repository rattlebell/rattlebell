// Whether this bell acts on each feature whose form in rattlebell.json or rattlebell.lock is laid down. A form counts
// nowhere before its line is true. The table stands alone in its file, so a spec can put another one in its place.
export const featureSupport = {
  devDependencies: false,
  gitDependencies: false,
  trustBudget: false,
  capabilityLock: false,
} as const;

type Feature = keyof typeof featureSupport;

// The features with a form in rattlebell.json.
export type ManifestFeature = Exclude<Feature, 'capabilityLock'>;

// The features with a form in rattlebell.lock.
export type LockfileFeature = Exclude<Feature, 'devDependencies' | 'trustBudget'>;
