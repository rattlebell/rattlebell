import { inspect } from 'node:util';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { runInterruptibly } from '@rattlebell/child-process/interrupt';
import { buildGithubRepositoryUrl, PUBLIC_REPOSITORY } from '@rattlebell/contract/site';

import type { DocumentedCommandEvent, ProtocolHost } from '../../command.ts';
import type { Answer, AnswerFields } from './answer.ts';
import type { SendProgress } from './call-progress.ts';
import type { CallQueue } from './call-queue.ts';
import type { Tool, ToolInput } from './tool.ts';

import { buildAnswer } from './answer.ts';
import { findCallFolder } from './call-folder.ts';
import { startCallProgress } from './call-progress.ts';

const ISSUES_URL = `${buildGithubRepositoryUrl(PUBLIC_REPOSITORY)}/issues`;

const buildBrokenCallError = (toolName: string): BellError =>
{
  return {
    code: 'internal',
    message: `The call of ${toolName} broke by an error bell did not expect.`,
    fix:
      `Call the tool again. If it breaks again, report it at ${ISSUES_URL} with the stack \`bell mcp\` wrote to stderr, which the client keeps in its log of the server.`,
  };
};

// A request the signal ended throws the reason of the signal, or an error of this name while it reads the body.
const isThrownByAbort = (signal: AbortSignal, error: unknown): boolean =>
{
  return signal.aborted && (error === signal.reason || (error instanceof Error && error.name === 'AbortError'));
};

// Runs one call of a client from its parsed input to its answer. It never throws, and it settles once no child of the
// call runs, also after a cancel, for which it answers null.
export const answerToolCall = async (params: {
  tool: Tool;
  input: ToolInput;
  // Aborts once the client cancels the call or the server ends.
  signal: AbortSignal;
  // null for a client that asked for no progress.
  sendProgress: SendProgress | null;
  serverFolderPath: string;
  openCallContext: ProtocolHost['openCallContext'];
  queue: CallQueue;
  reportNotice: (text: string) => void;
}): Promise<Answer | null> =>
{
  // A client can cancel a call before the server begins to run it.
  if (params.signal.aborted)
  {
    return null;
  }

  const notices: string[] = [];
  const compilerLines: string[] = [];
  const runningActivity = { label: `Running ${params.tool.name}`, progress: null };
  const progress = startCallProgress({ firstActivity: runningActivity, sendProgress: params.sendProgress });

  const noteEvent = (event: DocumentedCommandEvent): void =>
  {
    switch (event.kind)
    {
      case 'notice':
        notices.push(event.text);
        break;
      case 'compiler-output':
        compilerLines.push(event.line);
        break;
      case 'activity':
        progress.report(event);
        break;
      // Of a login and of a started program, which no tool brings.
      case 'device-code':
      case 'program-output':
        break;
    }
  };

  const buildCallAnswer = (outcome: BellResult<AnswerFields>, asOf: string | null): Answer =>
  {
    return buildAnswer({
      plan: params.tool.plan,
      outcome: outcome,
      start: params.input.start ?? 0,
      notices: notices,
      compilerLines: compilerLines,
      asOf: asOf,
    });
  };

  const runTool = async (): Promise<Answer | null> =>
  {
    const folderPath = await findCallFolder({
      serverFolderPath: params.serverFolderPath,
      folder: params.input.folder ?? null,
    });

    if (!folderPath.success)
    {
      return buildCallAnswer(folderPath, null);
    }

    const context = params.openCallContext({
      folderPath: folderPath.value,
      report: noteEvent,
      signal: params.signal,
    });
    const runWork = (): Promise<BellResult<AnswerFields>> =>
    {
      progress.report(runningActivity);

      return runInterruptibly(params.signal, () => params.tool.run(params.input, context)).finally(
        context.compilers.release,
      );
    };
    const outcome = params.tool.takesTurn
      ? await params.queue.runInTurn({
        toolName: params.tool.name,
        signal: params.signal,
        reportWait: (runningToolName) =>
        {
          progress.report({ label: `Waiting until ${runningToolName} ends`, progress: null });
        },
        runWork: runWork,
      })
      : await runWork();

    if (outcome === null || params.signal.aborted)
    {
      return null;
    }

    // Read once the command ended, since each saved answer it took counts.
    return buildCallAnswer(outcome, context.offline?.getOldestLoadTime()?.toISOString() ?? null);
  };

  // The client drops the token of its progress at the cancel, while the clean-up of the call goes on.
  params.signal.addEventListener('abort', progress.end, { once: true });

  try
  {
    return await runTool();
  }
  catch (e)
  {
    if (isThrownByAbort(params.signal, e))
    {
      return null;
    }

    params.reportNotice(`The call of ${params.tool.name} broke: ${inspect(e)}`);

    return buildCallAnswer({ success: false, error: buildBrokenCallError(params.tool.name) }, null);
  }
  finally
  {
    params.signal.removeEventListener('abort', progress.end);
    progress.end();
  }
};
