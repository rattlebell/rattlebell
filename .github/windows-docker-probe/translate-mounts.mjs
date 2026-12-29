// Stands before a Linux engine in WSL2 as the proxy of Docker Desktop does: it turns the source of each bind mount from
// a path of Windows into the path the engine reads it at. Called as <port> <engine host:port> <folder of the drives>.
import { createServer, request } from 'node:http';
import { connect } from 'node:net';

const [port, engine, drivesFolderPath] = process.argv.slice(2);
const [engineHost, enginePort] = engine.split(':');
const windowsPathExpression = /^([A-Za-z]):[\\/](.*)$/u;

const toEnginePath = (path) =>
{
  const [, drive, rest] = windowsPathExpression.exec(path) ?? [];

  return drive === undefined ? path : `${drivesFolderPath}/${drive.toLowerCase()}/${rest.replaceAll('\\', '/')}`;
};

const translateMounts = (body) =>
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
  incoming.method === 'POST' && /\/containers\/create(?:\?|$)/u.test(incoming.url);

const forward = (incoming, outgoing, headers) =>
{
  const forwarded = request({
    host: engineHost,
    port: enginePort,
    method: incoming.method,
    path: incoming.url,
    headers: headers,
  }, (answer) =>
  {
    outgoing.writeHead(answer.statusCode, answer.headers);
    // The head alone reaches a client that waits for the end of a container.
    outgoing.flushHeaders();
    answer.pipe(outgoing);
  });

  forwarded.on('error', () => outgoing.destroy());
  outgoing.on('close', () => forwarded.destroy());

  return forwarded;
};

const server = createServer((incoming, outgoing) =>
{
  if (!isContainerCreation(incoming))
  {
    incoming.pipe(forward(incoming, outgoing, incoming.headers));

    return;
  }

  const chunks = [];

  incoming.on('data', (chunk) => chunks.push(chunk));
  incoming.on('end', () =>
  {
    const body = translateMounts(Buffer.concat(chunks).toString('utf8'));
    const { 'transfer-encoding': _, ...headers } = incoming.headers;

    forward(incoming, outgoing, { ...headers, 'content-length': body.length }).end(body);
  });
});

// An attach turns its connection into a raw stream, which no HTTP client reads.
server.on('upgrade', (incoming, client, head) =>
{
  const upstream = connect({ host: engineHost, port: Number(enginePort), allowHalfOpen: true }, () =>
  {
    const headerLines = incoming.rawHeaders.flatMap((value, i) =>
      i % 2 === 0 ? [`${value}: ${incoming.rawHeaders[i + 1]}`] : []
    );

    upstream.write([`${incoming.method} ${incoming.url} HTTP/1.1`, ...headerLines, '', ''].join('\r\n'));
    upstream.write(head);
    client.pipe(upstream);
    upstream.pipe(client);
  });

  upstream.on('error', () => client.destroy());
  client.on('error', () => upstream.destroy());
});

server.listen(Number(port), '127.0.0.1');
