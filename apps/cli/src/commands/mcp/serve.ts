import type { Version } from '@rattlebell/contract/versions';

import type { ProtocolHost } from '../../command.ts';
import type { Tool } from './tool.ts';

// Answers the calls of a client until the input of the connection ends, bell is asked to stop, or the output breaks, and
// settles once every call has ended and no child of one runs.
export const serveTools = (params: {
  host: ProtocolHost;
  // The real path of the folder the server works in, which holds the folder of every call.
  folderPath: string;
  bellVersion: Version;
  instructions: string;
  tools: Tool[];
  // For a line on stderr, such as the stack of a bug.
  reportNotice: (text: string) => void;
}): Promise<void> =>
{
  return Promise.reject(new Error(`The server of ${params.tools.length} tools is not built yet.`));
};
