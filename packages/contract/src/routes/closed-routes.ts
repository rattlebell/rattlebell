import type { BellError } from '../errors.ts';

import { UPDATE_FIX, UPDATE_GUIDE_URL } from '../site.ts';

// Below API_BASE_PATH, each a GET: what bell up to 0.8.0 reads. The registry is to close them once it lists the compilers
// of the new contract; until then the route groups still hold them. They stand here as texts, so it can answer them
// once those entries are gone.
export const closedRoutePaths = [
  '/packages/:name/index',
  '/packages',
  '/trending',
  '/packages/:name/versions/:version/platform-checks/:rattle',
  '/platform-checks/latest',
  '/toolchains',
] as const;

// What the registry is to answer on each of them from then on. The code is one every released bell knows, since a bell
// shows its own text in place of an answer whose code it does not know. The message names the update itself, because a
// frozen install prints no fix.
export const closedRouteError: BellError = {
  code: 'invalid-request',
  message:
    `This version of bell is too old for the registry, which answers bell from version 0.9.0 on. Update bell as ${UPDATE_GUIDE_URL} shows.`,
  fix: UPDATE_FIX,
};
