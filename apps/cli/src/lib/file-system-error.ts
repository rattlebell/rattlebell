import type { BellError } from '@rattlebell/contract/errors';

// Apart from file-system.ts, so the pure code of resolve can word a failure that others met.
export const buildFileSystemError = (params: {
  // Such as read the file, which the path follows.
  action: string;
  path: string;
  // Such as EACCES.
  systemCode: string;
}): BellError =>
{
  return {
    code: 'file-system-failed',
    message: `rattlebell could not ${params.action} ${params.path}: the file system answered ${params.systemCode}.`,
    // Without the action and the path, which can name a file of a package.
    fix:
      `Find why the file system answered ${params.systemCode} for the path the message names, such as missing permissions, a full disk, or a read-only volume. Fix that cause, then run the same bell command again.`,
  };
};
