import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server';
import type { Version } from '@rattlebell/contract/versions';

import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { format } from 'node:util';

import type { ProtocolHost } from '../../command.ts';
import type { Answer } from './answer.ts';
import type { SendProgress } from './call-progress.ts';
import type { Tool, ToolInput } from './tool.ts';

import { createCallQueue } from './call-queue.ts';
import { answerToolCall } from './tool-call.ts';

// The SDK drops the answer of a cancelled call, but it wants one.
const cancelledResult: CallToolResult = {
  content: [{ type: 'text', text: 'The call was cancelled.' }],
  isError: true,
};

// Some clients pass on the one form and some the other, so an answer has both.
const answerToToolResult = (answer: Answer): CallToolResult =>
{
  return {
    structuredContent: answer.document,
    content: [{ type: 'text', text: JSON.stringify(answer.document) }],
    isError: answer.isError,
  };
};

const findSendProgress = (request: ServerContext['mcpReq']): SendProgress | null =>
{
  const progressToken = request._meta?.progressToken;

  if (progressToken === undefined)
  {
    return null;
  }

  return (message) =>
  {
    return request.notify({
      method: 'notifications/progress',
      params: { progressToken: progressToken, ...message },
    });
  };
};

// The SDK hands an error of the connection to the connection and to its server, so each is told once.
const createErrorReport = (reportNotice: (text: string) => void): (error: Error) => void =>
{
  const reportedErrors = new WeakSet<Error>();

  return (error) =>
  {
    if (!reportedErrors.has(error))
    {
      reportedErrors.add(error);
      reportNotice(`The connection to the MCP client: ${error.message}`);
    }
  };
};

// Answers the calls of a client until the input of the connection ends, bell is asked to stop, or the output breaks, and
// settles once every call has ended and no child of one runs.
export const serveTools = async (params: {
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
  const connection = params.host.openConnection();
  const serverEnd = new AbortController();
  const runningCalls = new Set<Promise<Answer | null>>();
  const queue = createCallQueue();
  const reportError = createErrorReport(params.reportNotice);

  const answerRequest = async (called: {
    tool: Tool;
    input: ToolInput;
    request: ServerContext['mcpReq'];
  }): Promise<CallToolResult> =>
  {
    const call = answerToolCall({
      tool: called.tool,
      input: called.input,
      // The SDK loses the signal of a request once the client sends another one with its id.
      signal: AbortSignal.any([called.request.signal, serverEnd.signal]),
      sendProgress: findSendProgress(called.request),
      serverFolderPath: params.folderPath,
      openCallContext: params.host.openCallContext,
      queue: queue,
      reportNotice: params.reportNotice,
    });

    runningCalls.add(call);

    const answer = await call.finally(() => runningCalls.delete(call));

    return answer === null ? cancelledResult : answerToToolResult(answer);
  };

  // The SDK may build more than one, since a client can probe the server before it opens its session.
  const buildServer = (): McpServer =>
  {
    const server = new McpServer({ name: 'bell', version: params.bellVersion }, {
      instructions: params.instructions,
      capabilities: { tools: { listChanged: false } },
      // Its default is the console, whose debug writes to stdout.
      logger: {
        debug: (...values) =>
        {
          params.reportNotice(format(...values));
        },
        warn: (...values) =>
        {
          params.reportNotice(format(...values));
        },
      },
    });

    server.server.onerror = reportError;

    for (const tool of params.tools)
    {
      server.registerTool(tool.name, {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      }, (input, context) => answerRequest({ tool: tool, input: input, request: context.mcpReq }));
    }

    return server;
  };

  const transport = new StdioServerTransport(connection.input, connection.output);
  const handle = serveStdio(buildServer, { transport: transport, onerror: reportError });
  const { promise: closed, resolve: noteClosed } = Promise.withResolvers<void>();
  const closeServer = transport.onclose;

  // The one place every end of the connection passes: of the input, of a broken output, and of handle.close.
  transport.onclose = () =>
  {
    serverEnd.abort();
    closeServer?.();
    noteClosed();
  };

  const stopServer = (): void =>
  {
    serverEnd.abort();
    void handle.close();
  };

  if (connection.stopSignal.aborted)
  {
    stopServer();
  }
  else
  {
    connection.stopSignal.addEventListener('abort', stopServer, { once: true });
  }

  await closed;
  await Promise.all(runningCalls);
};
