# LOLO Burger — restaurant ordering system

A self-hosted ordering system built for a burger restaurant in Egypt. It has two front ends on one server:

- **Customer PWA** (`/lolo-app/`) — menu with sections, search, favourites, item sheet with sizes/sauces/combos, cart, checkout with delivery zones and payment methods, order tracking, customer accounts, installable + offline (service worker).
- **Cashier dashboard** (`/`) — live order intake over SSE with a ringing alert, accept/reject, thermal receipt printing, kitchen prep list, availability toggles, a menu & price editor, add-item form, coupons, delivery zones, day totals and end-of-day close, plus web-push notifications.

**Stack:** Node.js with **zero npm dependencies** (only `http`, `fs`, `crypto`, `path`, `os`) serving static files and a JSON API; plain JavaScript/HTML/CSS front end with no build step; JSON files on disk as the datastore; Web Push (VAPID) with keys generated on first run; the printed menu PDF is produced with headless Chrome.

## Run it locally

```bash
# Node 18+ ; no install step, no dependencies
DASHBOARD_PASSWORD=choose-a-password PORT=8080 node server.js
```

- Dashboard: <http://localhost:8080> (log in with `DASHBOARD_PASSWORD`)
- Customer app: <http://localhost:8080/lolo-app/>
- On Windows you can double-click `start-dashboard.bat` instead (it starts the server and opens Chrome in kiosk-printing mode).

Everything the app writes lives in `data/` (orders, menu edits, settings, push subscriptions), created on first run. Delete that folder to start from a clean state. `data/` is git-ignored and contains customer data, so keep it out of version control.

## Layout

| Path | What it is |
| --- | --- |
| `server.js` | HTTP server, JSON API, SSE streams, push, day close |
| `cashier.html`, `app.js` | cashier dashboard |
| `lolo-app/` | customer PWA (`index.html`, `app.js`, `styles.css`, `sw.js`, `config.js`) |
| `lolo-app/config.js` | all shop settings in one place (name, area, phone, payments, trial mode) |
| `menu-data.js`, `lolo-app/menu-data.js` | the menu: sections, items, variants, prices, embedded photos |
| `push-lib.js` | Web Push encryption (RFC 8291 / aes128gcm) |
| `order-status.html` | public order-status page |
| `README-ar.md` | detailed documentation (Arabic) |
| `site-integration.md` | how a separate website can post orders to the server |

## Notes

- The UI is Arabic-first and RTL.
- Every dashboard API call needs the `X-Lolo-Token` header. The token is generated on first run, saved in `data/security.json`, and handed to the dashboard when it is unlocked with the password. Set `DASHBOARD_TOKEN` to choose it yourself.
- No secrets are committed: the dashboard password is read from the environment and push keys are generated per machine on first run.
