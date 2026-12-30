import type { FormatResult } from '@rattlebell/contract/format-command';

import { formatCommandJsonDocumentSchema, getFormatExitStatus } from '@rattlebell/contract/format-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand } from './project-process.ts';

export const callBellFormat = async (params: ProjectCall & { path: string; text: string; }): Promise<string> =>
{
  const result = await callProjectCommand<FormatResult>({
    ...params,
    command: 'fmt',
    // The name chooses the language. The file need not exist yet and its name can begin with a dash.
    args: ['--stdin', '--', params.path],
    inputText: params.text,
    read: (document) => formatCommandJsonDocumentSchema.safeParse(document).data,
    exitStatus: getFormatExitStatus,
  });

  if (
    result.source !== 'stdin' || result.isCheck || result.isChanged !== (result.text !== params.text)
    || (result.text.trim() === '' && params.text.trim() !== '')
  )
  {
    throw new Error('bell fmt did not return a formatted copy of the input. Check the version of bell.');
  }

  return result.text;
};
