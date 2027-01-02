import type { BellError, Result } from '@rattlebell/contract/errors';

import type { SignedAssignment } from '../checker/environment.ts';

import { drainServedFile, gatherServedFile } from '@rattlebell/archive/served-file';
import { CHECK_ASSIGNMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { decodeUtf8Text } from '@rattlebell/contract/utf8-text';

import { DOWNLOAD_FIX, loadSignedFile } from '../signed-file.ts';

// The assignment of every task keeps the bound of a check, since the handed entries make up nearly all of either.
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

// The assignment of a task behind its signed address, or why there is none, without the address: the task reports it.
export const loadSignedAssignment = async <TAssignment>(params: {
  fetch: typeof fetch;
  signedAssignment: SignedAssignment;
  // What an error calls the task, such as `check`.
  taskText: string;
  // Has to build on parseAssignment, so that its failure names no package and no address.
  parse: (text: string) => Result<TAssignment, string>;
}): Promise<Result<TAssignment, string>> =>
{
  const fileText = `the assignment of the ${params.taskText}`;
  const loaded = await loadSignedFile({
    fetch: params.fetch,
    signedUrl: params.signedAssignment.url,
    fileText: fileText,
  });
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

  if (gathered.value.integrity !== params.signedAssignment.integrity)
  {
    return { success: false, error: `${fileText} is not the one the ${params.taskText} was started with` };
  }

  const text = decodeUtf8Text(gathered.value.bytes);

  if (text === null)
  {
    return { success: false, error: `${fileText} is no UTF-8` };
  }

  const assignment = params.parse(text);

  return assignment.success
    ? assignment
    : { success: false, error: `${fileText} is not valid: ${assignment.error}` };
};
