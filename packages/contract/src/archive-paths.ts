import { z } from 'zod';

import { ARCHIVE_PATH_MAX_LENGTH } from './limits.ts';

// A path as the archive of a version names it, relative to the root of the package.
export const archivePathSchema = z.string().min(1).max(ARCHIVE_PATH_MAX_LENGTH);
