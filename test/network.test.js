import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { isPublicAddress, resolvePublicAddress } from '../src/net-guard.js';
import { startGuardProxy } from '../src/proxy.js';
import { scrape, simpleConfig, withFixture } from './helpers.js';

test('address ranges', () => {
  for (const address of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(address), true, address);
  for (const address of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'not-an-address',
  ]) assert.equal(isPublicAddress(address), false, address);
});

test('names are resolved before the check, and the exception is an exact host and port', async () => {
  await assert.rejects(resolvePublicAddress('localhost', '80'), /private network address/);
  await assert.rejects(resolvePublicAddress('[::1]', '80'), /private network address/);
  await assert.rejects(resolvePublicAddress('127.0.0.1', '81', ['127.0.0.1:80']), /private network address/);
  assert.equal(await resolvePublicAddress('127.0.0.1', '80', ['127.0.0.1:80']), '127.0.0.1');
});

test('the proxy refuses private targets for plain requests and for tunnels', async (t) => {
  const { fixture, host } = await withFixture(t);
  const proxy = await startGuardProxy();
  t.after(() => proxy.close());
  const { hostname, port } = new URL(proxy.url);

  const status = await new Promise((resolve, reject) => {
    http.get({ hostname, port, path: `http://${host}/` }, (reply) => resolve(reply.resume().statusCode)).on('error', reject);
  });
  assert.equal(status, 403);

  const tunnel = await new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () => socket.write(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n\r\n`));
    socket.once('data', (data) => resolve(String(data)));
    socket.on('error', reject);
  });
  assert.match(tunnel, /^HTTP\/1\.1 403/);
  assert.equal(fixture.requests.length, 0);
});

test('the proxy tunnels to an allowed target', async (t) => {
  const { host } = await withFixture(t);
  const proxy = await startGuardProxy([host]);
  t.after(() => proxy.close());
  const { hostname, port } = new URL(proxy.url);
  const body = await new Promise((resolve, reject) => {
    let received = '';
    const socket = net.connect(Number(port), hostname, () => socket.write(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n\r\n`));
    socket.once('data', () => {
      socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      socket.on('data', (chunk) => (received += chunk));
      socket.on('end', () => resolve(received));
    });
    socket.on('error', reject);
  });
  assert.match(body, /Fixture Shop/);
});

test('a page cannot make the browser reach an internal service', async (t) => {
  const internal = await withFixture(t);
  const target = `http://${internal.host}/secret`;
  const { host } = await withFixture(t, {
    routes: {
      '/redirect': (_request, response) => response.writeHead(302, { location: target }).end(),
      '/script': (_request, _response, html) =>
        html(200, `<ul><li class="product"><h2>Item</h2></li></ul><iframe src="${target}"></iframe>
          <script src="${target}"></script>
          <script>fetch('${target}', { mode: 'no-cors' }).catch(() => {}).then(() => {
            document.querySelector('h2').textContent = 'fetch finished';
            document.querySelector('li').classList.add('ready');
          });</script>`),
    },
  });

  const site = simpleConfig(host, { start: { urls: ['/redirect', '/script'] }, item_selector: 'li.ready' });
  const result = await scrape(site, host);
  assert.deepEqual(result.items.map((item) => item.title), ['fetch finished']);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0].url, /\/redirect$/);
  assert.equal(internal.fixture.requests.length, 0);
});

test('without the exception the fixture itself is out of reach', async (t) => {
  const { fixture, host } = await withFixture(t);
  const result = await scrape(simpleConfig(host), host, { allowPrivateHosts: [] });
  assert.equal(result.items.length, 0);
  assert.equal(result.problems[0].message, 'HTTP 403');
  assert.equal(fixture.requests.length, 0);
});
