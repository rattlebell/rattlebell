import { describe, expect, it } from 'vitest';

import { catchFirstStopSignal } from './stop-signal.ts';

const STOP_SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

const countStopListeners = (): number[] =>
{
  return STOP_SIGNALS.map((signal) => process.listenerCount(signal));
};

describe('catchFirstStopSignal', () =>
{
  it.each(STOP_SIGNALS)('aborts at the first %s and leaves the next signal to its default', (signal) =>
  {
    const listenerCounts = countStopListeners();
    const stopSignal = catchFirstStopSignal();

    expect(stopSignal.aborted).toBe(false);
    expect(countStopListeners()).toEqual(listenerCounts.map((count) => count + 1));

    process.emit(signal, signal);

    expect(stopSignal.aborted).toBe(true);
    expect(countStopListeners()).toEqual(listenerCounts);
  });
});
