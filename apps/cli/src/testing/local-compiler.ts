import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { createTemporaryFolder } from './temporary-folder.ts';

export const SPEC_LOCAL_COMMIT = '262e74238d0049f7019a0d92ef57b33da4f80d90';

// What a build of the Foundation's own CI says of itself.
const versionText = `version 0.1.0-ci
commit ${SPEC_LOCAL_COMMIT}
repository https://github.com/rattle-foundation/rattle
`;

// The first bytes of the compiler of such a build.
const macProgramBytes = Buffer.from('cffaedfe0c000001000000000200000000000000', 'hex');

// The files of an unpacked archive rattle-aarch64-macos that bell looks at. A null leaves the file out.
export const createSpecLocalCompiler = async (
  changedFiles: Record<string, string | Buffer | null> = {},
): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();
  const files: Record<string, string | Buffer | null> = {
    'rattle': macProgramBytes,
    'cargo-rattle': '#!/usr/bin/env python3\n',
    'libantt_facade.dylib': macProgramBytes,
    'library/core/src/lib.rt': '',
    'library/os/src/lib.rt': '',
    'library/global/src/lib.rt': '',
    'library/access/src/lib.rt': '',
    'library/alloc/src/lib.rt': '',
    'library/heap/src/lib.rt': '',
    'library/std/src/lib.rt': '',
    'VERSION': versionText,
    ...changedFiles,
  };

  for (const [filePath, content] of Object.entries(files))
  {
    if (content !== null)
    {
      await mkdir(dirname(join(folderPath, filePath)), { recursive: true });
      await writeFile(join(folderPath, filePath), content, { mode: filePath === 'rattle' ? 0o755 : 0o644 });
    }
  }

  return folderPath;
};
