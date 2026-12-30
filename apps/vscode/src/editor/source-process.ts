import type { BuildResultChecked } from '@rattlebell/contract/build-command';

import { posix } from 'node:path';

import { checkedBuildJsonDocumentSchema } from '@rattlebell/contract/build-command';

import type { ProjectCall } from './project-process.ts';
import type { ExtensionSettings } from './settings.ts';

import { isMacCompilerPath } from '../core/mac-compiler.ts';
import { settingNames } from '../core/setting-names.ts';
import { callProjectCommand } from './project-process.ts';

type SourceCall = ProjectCall & Pick<ExtensionSettings, 'sourceCheckTarget' | 'macCompilerPath'>;

// Source errors arrive through ProjectSourceError. Success must cover the whole project with the requested compiler.
export const checkBellSources = async (params: SourceCall): Promise<void> =>
{
  const { sourceCheckTarget: target, macCompilerPath } = params;

  if (target === null)
  {
    throw new Error(`Choose a compiler target in ${settingNames.sourceCheckTarget}.`);
  }

  const args: string[] = [];
  let compilerFolderPath: string | null = null;

  if (target === 'aarch64-darwin')
  {
    if (!isMacCompilerPath(macCompilerPath))
    {
      throw new Error(`Give ${settingNames.macCompilerPath} an absolute Mac path or leave it empty.`);
    }

    args.push('--target', target);
    if (macCompilerPath !== '')
    {
      args.push('--compiler', macCompilerPath);
      compilerFolderPath = posix.resolve(macCompilerPath);
    }
  }

  const result = await callProjectCommand<BuildResultChecked>({
    ...params,
    command: 'build --check',
    args: args,
    read: (document) => checkedBuildJsonDocumentSchema.safeParse(document).data,
    exitStatus: () => 0,
  });

  if (
    result.selectedProgram !== undefined || result.mode !== 'development'
    || result.target !== target || result.compilerFolderPath !== compilerFolderPath
  )
  {
    throw new Error('bell build --check returned a result for a different build. Check the version of bell.');
  }
};
