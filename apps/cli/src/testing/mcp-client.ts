import type { CallToolResult, ClientOptions, Transport } from '@modelcontextprotocol/client';
import type { Readable, Writable } from 'node:stream';

import { Client, parseJSONRPCMessage, serializeMessage } from '@modelcontextprotocol/client';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { createInterface } from 'node:readline';

// The ends of the pipes of a server that a client holds.
type ServerPipes = {
  // The stdin of the server.
  input: Writable;
  // The stdout of the server.
  output: Readable;
};

export type SpecMcpClient = {
  client: Client;
  // Each line the server wrote on its stdout, whether it is a message or not.
  lines: string[];
};

const buildPipeTransport = (pipes: ServerPipes, lines: string[]): Transport =>
{
  const transport: Transport = {
    start: () =>
    {
      createInterface({ input: pipes.output, crlfDelay: Infinity }).on('line', (line) =>
      {
        lines.push(line);

        // A line that is no message is left to the spec, which reads it in lines.
        if (parseJsonText(line) !== undefined)
        {
          transport.onmessage?.(parseJSONRPCMessage(JSON.parse(line)));
        }
      });

      return Promise.resolve();
    },
    send: (message) =>
    {
      pipes.input.write(serializeMessage(message));

      return Promise.resolve();
    },
    close: () =>
    {
      pipes.input.end();
      transport.onclose?.();

      return Promise.resolve();
    },
  };

  return transport;
};

// The client of the SDK over the pipes of a server, once it opened its session.
export const connectSpecMcpClient = async (pipes: ServerPipes, options: ClientOptions = {}): Promise<SpecMcpClient> =>
{
  const lines: string[] = [];
  const client = new Client({ name: 'spec', version: '1.0.0' }, options);

  await client.connect(buildPipeTransport(pipes, lines));

  return { client: client, lines: lines };
};

// The text of the one text block every answer of the server has.
export const getSpecAnswerText = (result: CallToolResult): string =>
{
  const [block] = result.content;

  if (block?.type !== 'text' || result.content.length !== 1)
  {
    throw new Error('The answer holds something else than one text block.');
  }

  return block.text;
};
