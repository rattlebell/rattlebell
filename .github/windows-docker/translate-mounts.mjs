// Stands in for the part of Docker Desktop that turns the source of each bind mount from a path of Windows, such as
// D:\work, into the path its Linux engine reads the folder at, since a plain engine refuses such a source. It passes all
// else on as it is. Called as <port> <engine host:port> <folder that holds each drive under its letter>.
import { createServer, request } from 'node:http';
import { connect } from 'node:net';

const [port, engineAddress, drivesFolderPath] = process.argv.slice(2);
const [engineHost, enginePort] = engineAddress.split(':');
const drivePathExpression = /^([A-Za-z]):[\\/](.*)$/u;

const toEnginePath = (path) =>
{
  const [, drive, rest] = drivePathExpression.exec(path) ?? [];

  return drive === undefined ? path : `${drivesFolderPath}/${drive.toLowerCase()}/${rest.replaceAll('\\', '/')}`;
};

const translateBindMounts = (body) =>
{
  const container = JSON.parse(body);

  for (const mount of container.HostConfig?.Mounts ?? [])
  {
    if (mount.Type === 'bind')
    {
      mount.Source = toEnginePath(mount.Source);
    }
  }

  return Buffer.from(JSON.stringify(container));
};

const isContainerCreation = (incoming) =>
{
  return incoming.method === 'POST' && /\/containers\/create(?:\?|$)/u.test(incoming.url);
};

const startEngineRequest = (incoming, outgoing, headers) =>
{
  const engineRequest = request({
    host: engineHost,
    port: enginePort,
    method: incoming.method,
    path: incoming.url,
    headers: headers,
  }, (answer) =>
  {
    outgoing.writeHead(answer.statusCode, answer.headers);
    // A client that waits for the end of a container needs the head before any body.
    outgoing.flushHeaders();
    answer.pipe(outgoing);
  });

  engineRequest.on('error', () => outgoing.destroy());
  outgoing.on('close', () => engineRequest.destroy());

  return engineRequest;
};

const server = createServer((incoming, outgoing) =>
{
  if (!isContainerCreation(incoming))
  {
    incoming.pipe(startEngineRequest(incoming, outgoing, incoming.headers));

    return;
  }

  const chunks = [];

  incoming.on('data', (chunk) => chunks.push(chunk));
  incoming.on('end', () =>
  {
    const body = translateBindMounts(Buffer.concat(chunks).toString('utf8'));
    // Node.js refuses a header that is undefined, so the one the new length replaces is left out.
    const { 'transfer-encoding': _, ...headers } = incoming.headers;

    startEngineRequest(incoming, outgoing, { ...headers, 'content-length': body.length }).end(body);
  });
});

// An attach turns its connection into a raw stream, which no HTTP client reads.
server.on('upgrade', (incoming, client, head) =>
{
  const engine = connect({ host: engineHost, port: Number(enginePort), allowHalfOpen: true }, () =>
  {
    const headerLines = incoming.rawHeaders.flatMap((value, i) =>
    {
      return i % 2 === 0 ? [`${value}: ${incoming.rawHeaders[i + 1]}`] : [];
    });

    engine.write([`${incoming.method} ${incoming.url} HTTP/1.1`, ...headerLines, '', ''].join('\r\n'));
    engine.write(head);
    client.pipe(engine);
    engine.pipe(client);
  });

  engine.on('error', () => client.destroy());
  client.on('error', () => engine.destroy());
});

server.listen(Number(port), '127.0.0.1');
