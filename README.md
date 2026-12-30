# Config-driven scraper

A small HTTP service that reads product listings from online shops with Playwright. Each shop is described by one JSON file: where the listings are, how to log in, how to find the next page, and which selectors hold each field. The service returns the products as JSON.

## Why config-driven

Shops change their markup far more often than the crawling logic changes. Keeping selectors in data means a redesign is a change to one JSON file, and adding a shop needs no new code. Configs hold only data: clean-up steps come from a fixed list (`number`, `match`, `replace`, `lowercase`, `largest_srcset`, `absolute_url`), and logins are given as names of environment variables. The schema is in `src/config.js`, and an invalid file stops the service from starting.

## Run it

Needs Node 22.13 or newer.

```sh
npm install
npm run browser         # downloads Chromium
cp .env.example .env    # then set API_KEY
npm run fixture         # local demo shop, in one terminal
npm start               # the service, in another
```

With `API_KEY` also set in your shell:

```sh
curl -X POST localhost:3000/scrape -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" -d '{"sites": ["fixture-shop"]}'
curl localhost:3000/status/JOB_ID -H "X-Api-Key: $API_KEY"
```

`GET /sites` lists the configs and `GET /jobs` the recent jobs. To scrape specific pages of a site, add `"urls": {"fixture-shop": ["/category/mugs"]}`.

`npm run check` runs the linter and the tests. The tests use only the local demo shop in `fixture/`.

## How it behaves

- Every endpoint except `/health` needs the API key.
- Page loads stay on the hosts named in the config. All browser traffic also goes through a local proxy that refuses private network addresses, including after redirects.
- Each config sets its own concurrency, delay between page loads and number of attempts. Timeouts, 429 and 5xx responses are retried, and `Retry-After` is followed up to 30 seconds.
- Pages that fail are listed under `problems`, and items without a required field are counted in `incomplete_items`, so a broken selector shows up in the result.

## Limits

- Jobs and results live in memory. A restart loses them, and only the last 50 finished jobs are kept.
- It is built for one process and one shared API key. There are no user accounts.
- It does not solve captchas or get around bot protection.
- It reads listing pages only and does not open each product page.

## Responsible use

Check the site's terms and `robots.txt` before you add a config; the service does not read `robots.txt` for you. Use only accounts you are allowed to use, keep the delay at one second or more on real sites, and stop if the owner asks.

## History

This started in June 2025 as a private tool and was reworked in December 2026 for release. The private history held
customer shop configs, so this repository starts from a clean snapshot.
