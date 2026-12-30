# LOLO Burger ordering system

The restaurant's own ordering system: customers order from an installable web app, and the cashier
sees each order arrive on a dashboard, accepts it, prints it and marks it ready. One Node process
serves both, with no build step and no dependencies.

## Stack

| What | How |
| --- | --- |
| Language | JavaScript (Node 18+), plain HTML and CSS |
| Runtime | Node with only the standard library: `http`, `fs`, `path`, `crypto`, `os` |
| Dependencies | none, and no npm install step |
| Storage | JSON files in `data/`, created on first run |
| Hosting | any machine that runs Node; the dashboard and the app are the same origin |

## How to run it

```bash
# from a clean checkout
DASHBOARD_PASSWORD=choose-a-password PORT=8080 node server.js
```

- Dashboard: <http://localhost:8080/> — unlock it with `DASHBOARD_PASSWORD`.
- Customer app: <http://localhost:8080/lolo-app/>

On Windows, `start-dashboard.bat` does the same and opens Chrome in kiosk-printing mode. Everything
the server writes lives in `data/` (orders, menu edits, settings, push subscriptions, customer
accounts); delete that folder to start from a clean state. `data/` is git-ignored because it holds
customer records.

Environment variables: `PORT`, `DASHBOARD_PASSWORD`, `DASHBOARD_TOKEN`, `OPEN_HOUR`, `CLOSE_HOUR`,
`DAY_START_HOUR`, `DAY_END_HOUR`. They are all read in `src/config.js` and `src/security.js`.

## File map

| Path | What it is |
| --- | --- |
| `server.js` | entry point: loads the saved state, starts the HTTP server |
| `start-dashboard.bat` | Windows launcher for the same thing |
| `src/` | server code, one job per file (see below) |
| `src/routes/` | one file per group of endpoints, in the order they are tried |
| `site/` | everything the browser gets |
| `site/menu-data.js` | the menu: sections, items, variants, prices, embedded photos |
| `site/lolo-app/` | the customer app (installable, works offline) |
| `docs/` | longer documents: Arabic manual, site integration, release notes |
| `data/` | local state written at runtime, git-ignored |

`src/` is small on purpose:

| File | Job |
| --- | --- |
| `config.js` | every path and environment value the server uses |
| `router.js` | hands a request to the route groups in order, then to static files |
| `http.js`, `static-files.js` | JSON responses, request bodies, files from `site/` |
| `security.js`, `password.js` | dashboard token, dashboard password, scrypt hashing |
| `receiving.js`, `settings.js`, `zones.js`, `coupons.js`, `codes.js` | one shop setting each |
| `menu.js` | the menu the dashboard controls: on/off, prices, added items, photos |
| `orders.js` | what an order is, how it is priced, and the day totals |
| `day.js` | the business-day counter and "تصفية" |
| `customers.js` | customer accounts and sessions |
| `push.js`, `push-lib.js` | web push: keys, subscriptions, aes128gcm payloads |
| `arrival.js` | the "has your order arrived?" question after delivery |
| `events.js` | the two server-sent event streams |
| `text.js`, `time.js`, `images.js`, `log.js` | small shared helpers |

## Notes

- The UI is Arabic-first and right to left.
- Every dashboard API call carries the `X-Lolo-Token` header. The token is generated on first run,
  kept in `data/security.json`, and handed to the dashboard when it is unlocked with the password.
- The public stream (`/api/menu-stream`) carries menu and receiving state only, never an order or a
  customer. Order data is on `/api/state` and `/api/stream`, both behind the token.
- Nothing under `data/` is reachable over HTTP.
