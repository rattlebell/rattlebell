import { tmpdir } from 'node:os';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../../command.ts';
import type { Answer, AnswerFields } from './answer.ts';
import type { ProgressMessage } from './call-progress.ts';

import { isInterrupted } from '@rattlebell/child-process/interrupt';

import { buildSpecCommandContextFromFetch } from '../../testing/command-context.ts';
import { buildSpecTool } from '../../testing/mcp-tools.ts';
import { createCallQueue } from './call-queue.ts';
import { answerToolCall } from './tool-call.ts';

type SpecCall = {
  answer: Answer | null;
  notices: string[];
  progressMessages: ProgressMessage[];
};

const answerSpecCall = async (params: {
  run: (context: CommandContext) => Promise<BellResult<AnswerFields>>;
  folder?: string;
  signal?: AbortSignal;
  offline?: CommandContext['offline'];
}): Promise<SpecCall> =>
{
  const notices: string[] = [];
  const progressMessages: ProgressMessage[] = [];

  const answer = await answerToolCall({
    tool: buildSpecTool({ name: 'spec', takesTurn: true, run: params.run }),
    input: { folder: params.folder },
    signal: params.signal ?? new AbortController().signal,
    sendProgress: (message) =>
    {
      progressMessages.push(message);

      return Promise.resolve();
    },
    serverFolderPath: tmpdir(),
    openCallContext: (call) =>
    {
      const context = buildSpecCommandContextFromFetch({
        cwd: call.folderPath,
        env: {},
        fetch: fetch,
        report: (event) =>
        {
          if (event.kind !== 'block-notice')
          {
            call.report(event);
          }
        },
      });

      return { ...context, offline: params.offline ?? null };
    },
    queue: createCallQueue(),
    reportNotice: (text) => notices.push(text),
  });

  return { answer: answer, notices: notices, progressMessages: progressMessages };
};

const succeed = (): Promise<BellResult<AnswerFields>> =>
{
  return Promise.resolve({ success: true, value: { name: 'spec' } });
};

describe('answerToolCall', () =>
{
  it('hands the notices and the lines of the compiler to the answer, and the activities to the progress', async () =>
  {
    const call = await answerSpecCall({
      run: (context) =>
      {
        context.report({ kind: 'activity', label: 'Proving app', progress: null });
        context.report({ kind: 'notice', text: 'A yank.' });
        context.report({ kind: 'compiler-output', stream: 'stderr', line: 'error: no proof' });

        return Promise.resolve({
          success: false,
          error: { code: 'not-found', message: 'It failed.', fix: 'Mend it.' },
        });
      },
    });

    expect(call.answer).toEqual({
      isError: true,
      document: {
        error: { code: 'not-found', fix: 'Mend it.' },
        leftOut: [],
        untrusted: { message: 'It failed.', notices: ['A yank.'], compilerOutput: ['error: no proof'] },
      },
    });
    expect(call.progressMessages).toEqual([{ progress: 1, message: 'Proving app' }]);
    expect(call.notices).toEqual([]);
  });

  it('names the age of the saved answers the command took, read once it ended', async () =>
  {
    let loadedAt: Date | null = null;

    const call = await answerSpecCall({
      offline: { getOldestLoadTime: () => loadedAt },
      run: () =>
      {
        loadedAt = new Date('2026-12-01T08:00:00.000Z');

        return succeed();
      },
    });

    expect(call.answer?.document['asOf']).toBe('2026-12-01T08:00:00.000Z');
  });

  it('refuses a folder outside the server before the tool runs', async () =>
  {
    const call = await answerSpecCall({
      folder: '..',
      run: () => Promise.reject(new Error('The tool ran.')),
    });

    expect(call.answer).toMatchObject({ isError: true, document: { error: { code: 'invalid-request' } } });
    expect(call.notices).toEqual([]);
  });

  it('answers nothing and runs nothing for a call whose signal aborted before it', async () =>
  {
    const call = await answerSpecCall({
      signal: AbortSignal.abort(),
      run: () => Promise.reject(new Error('The tool ran.')),
    });

    expect(call.answer).toBeNull();
    expect(call.notices).toEqual([]);
  });

  it('interrupts the work at the cancel, and answers nothing once it ended', async () =>
  {
    const canceller = new AbortController();
    const interrupts: boolean[] = [];

    const call = await answerSpecCall({
      signal: canceller.signal,
      run: () =>
      {
        interrupts.push(isInterrupted());
        canceller.abort();
        interrupts.push(isInterrupted());

        return succeed();
      },
    });

    expect(interrupts).toEqual([false, true]);
    expect(call.answer).toBeNull();
  });

  it('sends no progress from the cancel on, while the clean-up of the call goes on', async () =>
  {
    vi.useFakeTimers();
    onTestFinished(() =>
    {
      vi.useRealTimers();
    });

    const canceller = new AbortController();

    const call = await answerSpecCall({
      signal: canceller.signal,
      run: async (context) =>
      {
        context.report({ kind: 'activity', label: 'Proving app', progress: null });
        canceller.abort();
        context.report({ kind: 'activity', label: 'Removing the container', progress: null });
        await vi.advanceTimersByTimeAsync(60_000);

        return succeed();
      },
    });

    expect(call.progressMessages).toEqual([{ progress: 1, message: 'Proving app' }]);
  });

  it('takes the error of a request the cancel ended for no bug, and any other one for one', async () =>
  {
    const runCancelled = (error: Error | null): Promise<SpecCall> =>
    {
      const canceller = new AbortController();

      return answerSpecCall({
        signal: canceller.signal,
        run: () =>
        {
          canceller.abort();

          return Promise.reject(error ?? (canceller.signal.reason as Error));
        },
      });
    };

    expect((await runCancelled(null)).notices).toEqual([]);
    expect((await runCancelled(new Error('A bug in the clean-up.'))).notices).toEqual([
      expect.stringContaining('A bug in the clean-up.'),
    ]);
  });
});
