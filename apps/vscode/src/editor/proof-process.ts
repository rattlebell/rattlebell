import type { CheckCommandResult, ProveCommandResult } from '@rattlebell/contract/proof-command';

import {
  checkCommandJsonDocumentSchema,
  getCheckExitStatus,
  getProveExitStatus,
  proveCommandJsonDocumentSchema,
} from '@rattlebell/contract/proof-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand } from './project-process.ts';

export const callBellProof = (params: ProjectCall, command: 'check' | 'prove'): Promise<ProveCommandResult> =>
{
  if (command === 'check')
  {
    return callProjectCommand<CheckCommandResult>({
      ...params,
      command: command,
      args: [],
      read: (document) => checkCommandJsonDocumentSchema.safeParse(document).data,
      exitStatus: getCheckExitStatus,
    });
  }

  return callProjectCommand<ProveCommandResult>({
    ...params,
    command: command,
    args: [],
    read: (document) => proveCommandJsonDocumentSchema.safeParse(document).data,
    exitStatus: getProveExitStatus,
  });
};
