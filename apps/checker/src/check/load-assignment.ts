import type { CheckAssignment } from '@rattlebell/contract/check-assignment';
import type { BellError, Result } from '@rattlebell/contract/errors';

import type { SignedAssignment } from '../checker/environment.ts';

import { drainServedFile, gatherServedFile } from '@rattlebell/archive/served-file';
import { parseCheckAssignment } from '@rattlebell/contract/check-assignment';
import { CHECK_ASSIGNMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { decodeUtf8Text } from '@rattlebell/contract/utf8-text';

import { DOWNLOAD_FIX, loadSignedFile } from '../signed-file.ts';

const findAssignmentSizeFault = (sizeBytes: number): BellError | null =>
{
  return sizeBytes > CHECK_ASSIGNMENT_MAX_BYTES
    ? {
      code: 'invalid-request',
      message: `it is larger than ${CHECK_ASSIGNMENT_MAX_BYTES} bytes`,
      fix: DOWNLOAD_FIX,
    }
    : null;
};

// The assignment behind its signed address, or why there is none, without the address: the answer of the check says it.
export const loadAssignment = async (
  fetchAssignment: typeof fetch,
  signedAssignment: SignedAssignment,
): Promise<Result<CheckAssignment, string>> =>
{
  const fileText = 'the assignment of the check';
  const loaded = await loadSignedFile({ fetch: fetchAssignment, signedUrl: signedAssignment.url, fileText: fileText });
  const gathered = loaded.success
    ? await gatherServedFile((writeChunk) =>
    {
      return drainServedFile({
        stream: loaded.value,
        fileText: fileText,
        findSizeFault: findAssignmentSizeFault,
        writeChunk: writeChunk,
      });
    })
    : loaded;

  if (!gathered.success)
  {
    return { success: false, error: `${fileText} could not be loaded: ${gathered.error.message}` };
  }

  if (gathered.value.integrity !== signedAssignment.integrity)
  {
    return { success: false, error: `${fileText} is not the one the check was started with` };
  }

  const text = decodeUtf8Text(gathered.value.bytes);

  if (text === null)
  {
    return { success: false, error: `${fileText} is no UTF-8` };
  }

  const assignment = parseCheckAssignment(text);

  return assignment.success
    ? assignment
    : { success: false, error: `${fileText} is not valid: ${assignment.error}` };
};
