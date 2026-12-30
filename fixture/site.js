import http from 'node:http';

const PRODUCTS = {
  lamps: [
    ['Desk lamp', 'L-1', '$ 12.500,50'],
    ['Floor lamp', 'L-2', '$ 48.000,00', '$ 39.900,00'],
    ['Wall lamp', 'L-3', '$ 9.990,00'],
  ],
  mugs: [
    ['Blue mug', 'M-1', '$ 1.200,00'],
    ['Travel mug', 'M-2', '$ 3.450,00'],
  ],
};
const PAGE_SIZE = 2;

const layout = (body) => `<!doctype html><html lang="en"><title>Fixture Shop</title><body>
<nav class="categories">
  <a href="/category/lamps">Lamps</a> <a href="/category/mugs">Mugs</a>
  <a href="/account/login">Account</a> <a href="https://social.invalid/shop">Social</a>
</nav>${body}</body></html>`;

function product([title, sku, price, sale], signedIn) {
  const amount = sale ? `<del>${price}</del> <ins>${sale}</ins>` : `<span class="amount">${price}</span>`;
  // As in many wholesale shops, prices show only after login.
  return `<li class="product"><a href="/p/${sku}"><h2> ${title} </h2></a>
  <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-srcset="/img/${sku}-300.webp 300w, /img/${sku}-900.webp 900w">
  <span class="price">${signedIn ? amount : 'Log in to see prices'}</span>
  <button data-sku="${sku}">Add</button></li>`;
}

/**
 * A small shop with the features the scraper supports. `requests` records every
 * hit; `routes` lets a test add or replace a path with its own handler.
 */
export function createFixtureSite({ routes = {} } = {}) {
  const requests = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://fixture');
    requests.push({ path: url.pathname + url.search, at: Date.now(), cookie: request.headers.cookie });
    const html = (status, body, headers = {}) =>
      response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(layout(body));
    const signedIn = /\bsession=ok\b/.test(request.headers.cookie ?? '');

    if (routes[url.pathname]) return routes[url.pathname](request, response, html);
    if (url.pathname === '/') return html(200, '<h1>Welcome</h1>');
    if (url.pathname === '/account/login' && request.method === 'POST') {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        const form = new URLSearchParams(body);
        const ok = form.get('username') === 'demo' && form.get('password') === 'demo';
        return ok
          ? html(200, '<p class="signed-in">Hello</p>', { 'set-cookie': 'session=ok; Path=/; HttpOnly' })
          : html(200, '<p class="error">Wrong login</p>');
      });
      return;
    }
    if (url.pathname === '/account/login') {
      return html(200, `<form method="post"><input id="username" name="username">
        <input id="password" name="password" type="password"><button type="submit">Log in</button></form>`);
    }
    const category = PRODUCTS[url.pathname.match(/^\/category\/(\w+)$/)?.[1]];
    if (category) {
      const page = Number(url.searchParams.get('page') ?? 1);
      const items = category.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
      const next = page * PAGE_SIZE < category.length ? `<a class="next" href="?page=${page + 1}">Next</a>` : '';
      return html(200, `<ul>${items.map((item) => product(item, signedIn)).join('')}</ul>${next}`);
    }
    html(404, '<h1>Not found</h1>');
  });

  return {
    requests,
    listen: (port = 0) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(`127.0.0.1:${server.address().port}`));
      }),
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
