import { describe, expect, it, onTestFinished } from 'vitest';

import { catchFirstStopSignal } from './stop-signal.ts';

const STOP_SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

const catchSpecStopSignal = (): AbortSignal =>
{
  const standingListeners = STOP_SIGNALS.map((signal) => ({ signal: signal, listeners: process.listeners(signal) }));

  onTestFinished(() =>
  {
    for (const { signal, listeners } of standingListeners)
    {
      const ownListeners = process.listeners(signal).filter((listener) => !listeners.includes(listener));

      ownListeners.forEach((listener) => process.removeListener(signal, listener));
    }
  });

  return catchFirstStopSignal();
};

describe('catchFirstStopSignal', () =>
{
  it.each(STOP_SIGNALS)('aborts at the first %s, and leaves the next one to its default', (signal) =>
  {
    const listenerCount = process.listenerCount(signal);
    const stopSignal = catchSpecStopSignal();

    expect(stopSignal.aborted).toBe(false);
    expect(process.listenerCount(signal)).toBe(listenerCount + 1);

    process.emit(signal, signal);

    expect(stopSignal.aborted).toBe(true);
    expect(process.listenerCount(signal)).toBe(listenerCount);
  });

  it('still takes the first SIGTERM after a SIGINT, so a client that sends both cuts no clean-up short', () =>
  {
    const listenerCount = process.listenerCount('SIGTERM');

    catchSpecStopSignal();
    process.emit('SIGINT', 'SIGINT');

    expect(process.listenerCount('SIGTERM')).toBe(listenerCount + 1);
  });
});
