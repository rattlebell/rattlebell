type EarlierLockfileOriginCommit = {
  kind: 'commit';
  // The full id.
  commit: string;
};

type EarlierLockfileOriginFile = {
  kind: 'file';
  // Absolute.
  path: string;
};

// Where a lockfile the project had before comes from.
export type EarlierLockfileOrigin = EarlierLockfileOriginCommit | EarlierLockfileOriginFile;
