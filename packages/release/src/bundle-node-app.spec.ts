import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NodeAppBundle } from './bundle-node-app.ts';

import { reportNodeAppBundleFailures } from './bundle-node-app.ts';
import { formatThirdPartyNoticesFailure } from './third-party-notices.ts';

const previousExitCode = process.exitCode;

describe('reportNodeAppBundleFailures', () =>
{
  beforeEach(() =>
  {
    process.exitCode = undefined;
  });

  afterEach(() =>
  {
    process.exitCode = previousExitCode;
    vi.restoreAllMocks();
  });

  it('prints nothing and leaves the exit code of a written bundle', () =>
  {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    reportNodeAppBundleFailures({ outcome: 'written' });

    expect(consoleError).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('prints each failure of a bundle without notices and exits with 1', () =>
  {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bundle: NodeAppBundle = {
      outcome: 'notices-failed',
      failures: [
        { reason: 'notice-missing', packageId: 'spdx-exceptions@2.5.0' },
        { reason: 'license-unreadable', packageId: 'zod@4.5.4' },
      ],
    };

    reportNodeAppBundleFailures(bundle);

    expect(consoleError.mock.calls).toEqual([
      [formatThirdPartyNoticesFailure({ reason: 'notice-missing', packageId: 'spdx-exceptions@2.5.0' })],
      [formatThirdPartyNoticesFailure({ reason: 'license-unreadable', packageId: 'zod@4.5.4' })],
    ]);
    expect(process.exitCode).toBe(1);
  });
});
