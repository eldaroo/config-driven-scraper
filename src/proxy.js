import http from 'node:http';
import net from 'node:net';
import { pipeline } from 'node:stream';
import { resolvePublicAddress } from './net-guard.js';

const CONNECT_TIMEOUT_MS = 15_000;

/**
 * Local forward proxy that Chromium is forced through. Checking URLs before
 * page.goto() is not enough: redirects, scripts and changing DNS answers can
 * still reach an internal host. Here every connection is checked, and made to
 * the same address that was checked.
 */
export async function startGuardProxy(allowPrivate = []) {
  const sockets = new Set();
  const server = http.createServer(async (request, response) => {
    const refuse = (status, message) => {
      if (response.headersSent) return response.destroy();
      response.writeHead(status, { 'content-type': 'text/plain' }).end(message);
    };
    let url, address;
    try {
      url = new URL(request.url);
      if (url.protocol !== 'http:') throw new Error('Only absolute http URLs are proxied');
      address = await resolvePublicAddress(url.hostname, url.port || '80', allowPrivate);
    } catch (error) {
      return refuse(403, `Blocked: ${error.message}`);
    }
    const headers = { ...request.headers, host: url.host };
    delete headers['proxy-connection'];
    const upstream = http.request(
      { host: address, port: url.port || 80, method: request.method, path: url.pathname + url.search, headers },
      (reply) => {
        response.writeHead(reply.statusCode, reply.headers);
        pipeline(reply, response, () => {});
      },
    );
    upstream.setTimeout(CONNECT_TIMEOUT_MS * 4, () => upstream.destroy(new Error('Upstream timeout')));
    upstream.on('error', (error) => refuse(502, error.message));
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  });

  server.on('connect', async (request, client, head) => {
    client.on('error', () => client.destroy());
    let target, address;
    try {
      target = new URL(`https://${request.url}`);
      address = await resolvePublicAddress(target.hostname, target.port || '443', allowPrivate);
    } catch {
      return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    }
    if (client.destroyed) return;
    const upstream = net.connect({ host: address, port: Number(target.port || 443) });
    sockets.add(upstream);
    upstream.setTimeout(CONNECT_TIMEOUT_MS, () => upstream.destroy(new Error('Connect timeout')));
    upstream.once('connect', () => {
      upstream.setTimeout(0);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      pipeline(client, upstream, client, () => {});
    });
    upstream.on('error', () => client.destroy());
    upstream.on('close', () => sockets.delete(upstream));
    client.on('close', () => upstream.destroy());
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        for (const socket of sockets) socket.destroy();
      }),
  };
}
