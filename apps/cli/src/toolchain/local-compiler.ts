import type { FileHandle } from 'node:fs/promises';

import { access, constants, open, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { UnpackedToolchain } from '@rattlebell/proof-system/proof-system';

import {
  compilerDistributions,
  compilerIdentitySchema,
  compilerTargetTexts,
  DEFAULT_COMPILER_DISTRIBUTION,
  formatCompilerText,
} from '@rattlebell/contract/compilers';

import { ABSENT_SYSTEM_CODES, attemptFileSystemCall, attemptFileSystemCallTolerating } from '../lib/file-system.ts';

// The compiler of a Mac as the Rattle Foundation packs it, in a folder a person names with --compiler. Its tool reads the
// library as sources, where the one of x86-64 Linux reads compiled interfaces.
const COMPILER_PATH = 'rattle';
const VERSION_PATH = 'VERSION';
// The roots of the seven crates the Mac driver builds, including the ones std depends on.
const libraryCrates = ['core', 'os', 'global', 'access', 'alloc', 'heap', 'std'];
const packageFilePaths = [
  COMPILER_PATH,
  'cargo-rattle',
  'libantt_facade.dylib',
  ...libraryCrates.map((name) => `library/${name}/src/lib.rt`),
  VERSION_PATH,
];

// How a program for arm64 starts in the format of macOS: the magic number for 64 bits, then the type of the processor.
const macProgramStart = Buffer.from('cffaedfe0c000001', 'hex');

const buildNoCompilerError = (folderPath: string, fault: string): BellError =>
{
  return {
    code: 'invalid-request',
    message: `--compiler names ${folderPath}, which is no Rattle compiler for ${
      compilerTargetTexts['aarch64-darwin']
    }: ${fault}.`,
    fix:
      'Unpack the rattle-aarch64-macos archive of the Rattle Foundation with all its files and their permissions. Name that folder, or leave out --compiler to use a compiler from the registry.',
  };
};

const isFilePresent = async (path: string): Promise<BellResult<boolean>> =>
{
  const stats = await attemptFileSystemCallTolerating({
    action: 'read the type of',
    path: path,
    toleratedSystemCodes: ABSENT_SYSTEM_CODES,
    call: () => stat(path),
  });

  return stats.success ? { success: true, value: stats.value?.isFile() ?? false } : stats;
};

const loadFileStart = async (path: string, byteCount: number): Promise<BellResult<Buffer>> =>
{
  return attemptFileSystemCall({
    action: 'read the file',
    path: path,
    call: async () =>
    {
      const file: FileHandle = await open(path);

      try
      {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(byteCount), 0, byteCount, 0);

        return buffer.subarray(0, bytesRead);
      }
      finally
      {
        await file.close();
      }
    },
  });
};

// The identity a package states of itself, in lines such as `commit <commit>`; null for a text that states none.
const parseVersionText = (text: string): CompilerIdentity | null =>
{
  const valueByName = new Map(
    text.split('\n').map((line): [string, string] =>
    {
      const [name = '', ...words] = line.trim().split(' ');

      return [name, words.join(' ')];
    }),
  );
  const { owner, name } = compilerDistributions[DEFAULT_COMPILER_DISTRIBUTION].repository;

  if (valueByName.get('repository') !== `https://github.com/${owner}/${name}`)
  {
    return null;
  }

  const compiler = compilerIdentitySchema.safeParse({
    distribution: DEFAULT_COMPILER_DISTRIBUTION,
    version: valueByName.get('version'),
    commit: valueByName.get('commit'),
    target: 'aarch64-darwin',
  });

  return compiler.success ? compiler.data : null;
};

// Reads the folder and starts nothing of it. What it answers rests on the word of the folder alone: no integrity stands
// behind it.
export const loadLocalCompiler = async (folderPath: string): Promise<BellResult<UnpackedToolchain>> =>
{
  for (const filePath of packageFilePaths)
  {
    const isPresent = await isFilePresent(join(folderPath, filePath));

    if (!isPresent.success)
    {
      return isPresent;
    }

    if (!isPresent.value)
    {
      return { success: false, error: buildNoCompilerError(folderPath, `it holds no file ${filePath}`) };
    }
  }

  const programPath = join(folderPath, COMPILER_PATH);

  // Python reads cargo-rattle as a script. Only rattle itself needs execute permission for the current user.
  if (process.platform !== 'win32')
  {
    const permission = await attemptFileSystemCallTolerating({
      action: 'check execute permission on',
      path: programPath,
      toleratedSystemCodes: ['EACCES', 'EPERM'],
      call: () => access(programPath, constants.X_OK),
    });

    if (!permission.success)
    {
      return permission;
    }

    if (permission.value === null)
    {
      return { success: false, error: buildNoCompilerError(folderPath, 'its rattle is not executable') };
    }
  }

  // The fourth word is the Mach-O file type. A library for the same processor has the same first two words.
  const programStart = await loadFileStart(programPath, 16);

  if (!programStart.success)
  {
    return programStart;
  }

  if (
    !programStart.value.subarray(0, macProgramStart.length).equals(macProgramStart)
    || programStart.value.length < 16 || programStart.value.readUInt32LE(12) !== 2
  )
  {
    return {
      success: false,
      error: buildNoCompilerError(folderPath, `its ${COMPILER_PATH} is no program for macOS on Apple silicon`),
    };
  }

  const versionPath = join(folderPath, VERSION_PATH);
  const versionText = await attemptFileSystemCall({
    action: 'read the file',
    path: versionPath,
    call: () => readFile(versionPath, 'utf8'),
  });

  if (!versionText.success)
  {
    return versionText;
  }

  const compiler = parseVersionText(versionText.value);

  return compiler === null
    ? {
      success: false,
      error: buildNoCompilerError(
        folderPath,
        `its file ${VERSION_PATH} names no version and commit of the Rattle Foundation`,
      ),
    }
    : { success: true, value: { compiler: compiler, folderPath: folderPath, integrities: null } };
};

export const formatLocalCompilerNotice = ({ compiler, folderPath }: UnpackedToolchain): string =>
{
  return `Using the local compiler in ${folderPath}. Its VERSION file names ${
    formatCompilerText(compiler)
  } at commit ${compiler.commit}. This build skips the registry integrity check and leaves the lockfile unchanged.`;
};
