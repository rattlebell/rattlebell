import type { BellError } from '../errors.ts';

import { PRODUCTION_ORIGIN, UPDATE_FIX } from '../site.ts';

// Below API_BASE_PATH, each a GET: what bell up to 0.8.0 reads and the registry no longer answers. They stand here as
// texts, so the registry can answer them once their entries are gone from the route groups.
export const closedRoutePaths = [
  '/packages/:name/index',
  '/packages',
  '/trending',
  '/packages/:name/versions/:version/platform-checks/:rattle',
  '/platform-checks/latest',
  '/toolchains',
] as const;

// What the registry answers on each of them. The code is one every released bell knows, since a bell shows its own text
// in place of an answer whose code it does not know. The message names the update itself, because a frozen install
// prints no fix.
export const closedRouteError: BellError = {
  code: 'invalid-request',
  message:
    `This version of bell is too old for the registry, which answers bell from version 0.9.0 on. Update bell as ${PRODUCTION_ORIGIN}/docs/install-the-cli#update shows.`,
  fix: UPDATE_FIX,
};
