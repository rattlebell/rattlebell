import type { CommandEventActivity } from '../../command.ts';

import { formatActivityText } from '../../output/activity-text.ts';

// Below the 30 to 60 seconds after which a client ends a call that says nothing.
const REPEAT_INTERVAL_MS = 10_000;

type CallActivity = Pick<CommandEventActivity, 'label' | 'progress'>;

// The fields of the protocol; progress only ever grows, and it is a share of nothing.
export type ProgressMessage = {
  progress: number;
  message: string;
};

export type SendProgress = (message: ProgressMessage) => Promise<void>;

export type CallProgress = {
  // Sends an activity of another label at once; the count of the same one goes out with the next repetition.
  report: (activity: CallActivity) => void;
  // Nothing is sent from here on.
  end: () => void;
};

const silentProgress: CallProgress = { report: () => undefined, end: () => undefined };

// Tells the client what the call does, at each new activity and again every 10 s, until the call ended.
export const startCallProgress = (params: {
  // What the call does before its first report.
  firstActivity: CallActivity;
  // null for a client that asked for no progress.
  sendProgress: SendProgress | null;
}): CallProgress =>
{
  const sendProgress = params.sendProgress;

  if (sendProgress === null)
  {
    return silentProgress;
  }

  let activity = params.firstActivity;
  let sentCount = 0;
  let ended = false;

  const sendActivity = (): void =>
  {
    sentCount += 1;

    // The call goes on without its progress; a connection that broke ends it by its signal.
    sendProgress({ progress: sentCount, message: formatActivityText(activity) }).catch(() => undefined);
  };

  const repeatTimer = setInterval(sendActivity, REPEAT_INTERVAL_MS);

  repeatTimer.unref();

  return {
    report: (nextActivity) =>
    {
      if (ended)
      {
        return;
      }

      const isNew = nextActivity.label !== activity.label;

      activity = nextActivity;

      if (isNew)
      {
        sendActivity();
      }
    },
    end: () =>
    {
      ended = true;
      clearInterval(repeatTimer);
    },
  };
};
