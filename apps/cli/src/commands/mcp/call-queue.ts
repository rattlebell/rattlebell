type QueuedCall<TResult> = {
  toolName: string;
  // Of the call: one that aborts while the call waits takes it out of the queue.
  signal: AbortSignal;
  // Told of the tool that has the turn, once the call has to wait and each time the turn passes to another one.
  reportWait: (runningToolName: string) => void;
  runWork: () => Promise<TResult>;
};

export type CallQueue = {
  // Runs the work once each call before it ended, and passes the turn on once the work settled. Answers null for a call
  // that was cancelled before its turn, whose work never runs.
  runInTurn: <TResult>(call: QueuedCall<TResult>) => Promise<TResult | null>;
};

type WaitingCall = {
  toolName: string;
  reportWait: (runningToolName: string) => void;
  takeTurn: () => void;
};

export const createCallQueue = (): CallQueue =>
{
  const waitingCalls: WaitingCall[] = [];
  let runningToolName: string | null = null;

  const passTurn = (): void =>
  {
    const nextCall = waitingCalls.shift();

    if (nextCall === undefined)
    {
      runningToolName = null;

      return;
    }

    runningToolName = nextCall.toolName;
    nextCall.takeTurn();

    for (const waitingCall of waitingCalls)
    {
      waitingCall.reportWait(nextCall.toolName);
    }
  };

  // Whether the call has the turn; false for one that left the queue.
  const waitForTurn = (call: QueuedCall<unknown>): Promise<boolean> =>
  {
    if (call.signal.aborted)
    {
      return Promise.resolve(false);
    }

    if (runningToolName === null)
    {
      runningToolName = call.toolName;

      return Promise.resolve(true);
    }

    call.reportWait(runningToolName);

    return new Promise((resolve) =>
    {
      const leaveQueue = (): void =>
      {
        waitingCalls.splice(waitingCalls.indexOf(waitingCall), 1);
        resolve(false);
      };
      const waitingCall: WaitingCall = {
        toolName: call.toolName,
        reportWait: call.reportWait,
        takeTurn: () =>
        {
          call.signal.removeEventListener('abort', leaveQueue);
          resolve(true);
        },
      };

      waitingCalls.push(waitingCall);
      call.signal.addEventListener('abort', leaveQueue, { once: true });
    });
  };

  return {
    runInTurn: async (call) =>
    {
      if (!await waitForTurn(call))
      {
        return null;
      }

      try
      {
        // The signal may have aborted between the turn and this line.
        return call.signal.aborted ? null : await call.runWork();
      }
      finally
      {
        passTurn();
      }
    },
  };
};
