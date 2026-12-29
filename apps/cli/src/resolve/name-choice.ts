import type { BellResult } from '@rattlebell/contract/errors';

import { findClosestName } from '../lib/closest-name.ts';

export type NamedCall = {
  name: string;
  callText: string;
};

// The fix for a name nothing has: the call for the name it most likely means, else the first call as an example.
export const formatClosestNameFix = (params: {
  // As a person typed it.
  wantedName: string;
  calls: [NamedCall, ...NamedCall[]];
  // Follows the call of the closest name alone, such as ", with the same arguments", since what else the call held was
  // meant for no other name; empty for none.
  closestCallClause: string;
}): string =>
{
  const closestName = findClosestName(params.wantedName, params.calls.map((call) => call.name));
  const closestCall = params.calls.find((call) => call.name === closestName);

  return closestCall === undefined
    ? `Name one of them, such as \`${params.calls[0].callText}\`.`
    : `Run \`${closestCall.callText}\`, the closest name${params.closestCallClause}.`;
};

// The one of the names a person typed.
export const chooseNamed = <TName extends string>(params: {
  wantedName: string;
  names: [TName, ...TName[]];
  // What the message says before the wanted name, such as "@acme/http 1.2.0 has no program".
  messageStart: string;
  // The call of the command that takes the name.
  formatCall: (name: TName) => string;
  // As formatClosestNameFix takes it.
  closestCallClause: string;
  unknownNameCode: 'invalid-request' | 'program-not-found';
}): BellResult<TName> =>
{
  const foundName = params.names.find((name) => name === params.wantedName);

  if (foundName !== undefined)
  {
    return { success: true, value: foundName };
  }

  const toNamedCall = (name: TName): NamedCall =>
  {
    return { name: name, callText: params.formatCall(name) };
  };
  const [firstName, ...otherNames] = params.names;

  return {
    success: false,
    error: {
      code: params.unknownNameCode,
      message: `${params.messageStart} "${params.wantedName}". It has ${params.names.join(', ')}.`,
      fix: formatClosestNameFix({
        wantedName: params.wantedName,
        calls: [toNamedCall(firstName), ...otherNames.map(toNamedCall)],
        closestCallClause: params.closestCallClause,
      }),
    },
  };
};
