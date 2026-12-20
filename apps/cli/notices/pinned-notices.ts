import type { PinnedNotice } from './third-party-notices.ts';

// The notices of bundled packages that ship no licence file, each for the licence it was written for.
export const pinnedNotices: Record<string, PinnedNotice> = {
  'spdx-exceptions': {
    license: 'CC-BY-3.0',
    text: `Copyright © 2010-2015 Linux Foundation and its Contributors. Licensed under the Creative Commons Attribution
License 3.0 Unported. All other rights are expressly reserved.

https://creativecommons.org/licenses/by/3.0/`,
  },
  'spdx-license-ids': {
    license: 'CC0-1.0',
    text: `Dedicated to the public domain under the Creative Commons Zero v1.0 Universal dedication.

https://creativecommons.org/publicdomain/zero/1.0/`,
  },
};
