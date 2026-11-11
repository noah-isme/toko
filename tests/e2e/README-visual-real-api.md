# Visual E2E Tests with Real Toko API

This directory contains visual end-to-end tests that capture screenshots of the Toko application while integrating with the real `toko-api` backend.

## Test Files

- **`visual-real-api.spec.ts`** - Main visual test suite that captures screenshots of all key user flows
- **`fixtures/real-api-auth.fixture.ts`** - Test fixture for authenticating with the real API
- **`fixtures/real-api.fixture.ts`** - Test fixture for real API configuration

## Running the Tests

### Prerequisites

The recommended path is to let the runner start both services. It reads the
API port from `toko-api/.env`, uses deterministic local shipping rates, and
passes the same API URL to the frontend and Playwright:

```bash
pnpm e2e:visual:real-api:run   # runs scripts/run-visual-real-api-tests.sh
```

For manual startup:

1. **Start the toko-api** (in a separate terminal):

   ```bash
   cd ../toko-api
   docker-compose up -d
   set -a; source .env; set +a; make migrate-up
   make dev-e2e
   ```

   `make dev-e2e` uses the deterministic `rajaongkir-mock` provider so the
   checkout flow does not require external shipping credentials. The API port
   comes from `toko-api/.env` and defaults to `8080`.

2. **Start the frontend with real API** (in another terminal, using the API's
   configured port):

   ```bash
   NEXT_PUBLIC_API_MOCKING=false NEXT_PUBLIC_API_URL=http://localhost:58081/api/v1 pnpm dev
   ```

### Run Visual Tests

```bash
# Run all visual tests with real API
pnpm e2e:visual:real-api

# Run specific test file
pnpm e2e visual-real-api.spec.ts --project=chromium-real-api

# Run with different viewports
pnpm e2e:mobile      # Mobile Chrome
pnpm e2e:tablet      # Tablet
```

### Automated Script

Use the provided script to run everything:

```bash
pnpm e2e:visual:real-api:run   # runs scripts/run-visual-real-api-tests.sh
```

## Order flow (real API)

`order-flow-real-api.spec.ts` drives one complete purchase through the storefront against the
real `toko-api`. There are no mocks: no MSW, no `NEXT_PUBLIC_API_URL=mock`. It is a single
serial `test.describe` that shares one browser session, and it creates a fresh customer per run
(unique email), so it does not depend on existing data beyond a seeded catalog.

### Scenario

1. Register a new customer through the UI (the API needs no email verification locally), then
   log in through the UI.
2. Browse `/products`, open the first in-stock product (with at least two units in a variant),
   pick the variant and add it to the cart. Check the cart badge, the cart drawer (item, quantity,
   price) and raise the quantity to 2 on the cart page.
3. Go to checkout, add an address in the address book, pick the last quoted shipping service
   (deterministic `rajaongkir-mock` rates) and the **Transfer Bank** payment method. Check that the
   summary adds up (subtotal + tax + shipping, no discount).
4. Place the order. Check the review/payment page (order id, address, total), upload a payment
   proof, and check the confirmation page (order number, total).
5. Fetch the order, its list entry and its payment status through the API with the customer's
   token and compare status, items, quantity, pricing and address with what the UI showed.
6. Open order history and order detail and check the order and its status.
7. Advance the payment with a signed payment webhook and check the transition in the order
   detail, order history and confirmation page. A forged webhook is rejected first. This step is
   skipped (with the reason in the report) unless the spec has the API's `MIDTRANS_SERVER_KEY`
   (see below).
8. Negative checks, each with its own throwaway customer: checkout with an empty cart is rejected
   and creates no order, `/checkout` sends an empty cart back to `/cart`, and quantities of 0, -1
   and `stock + 1` are rejected.

### Prerequisites

- Docker for Postgres and Redis, with migrations applied (the migrations seed the catalog):

  ```bash
  cd ../toko-api
  docker-compose up -d
  set -a; source .env; set +a; make migrate-up
  ```

- The API, started with deterministic shipping and these local overrides. Environment variables
  win over `toko-api/.env`, and `.env` is not modified:

  ```bash
  cd ../toko-api
  set -a; source .env; set +a
  export RATE_LIMIT_GLOBAL_MAX=100000 RATE_LIMIT_USER_MAX=100000 \
         RATE_LIMIT_IP_MAX=100000 RATE_LIMIT_LOGIN_MAX=100000   # the 120/min default gives 429s
  export SECURITY_CSRF_ENABLED=true         # required: the UI login/register forms need the CSRF cookie
  export PAYMENT_PROVIDER=stub              # local gateway stub (needed for steps 7 and 7a)
  export MIDTRANS_SERVER_KEY=e2e-local-webhook-key   # test-only key, lets the spec sign webhooks
  make dev-e2e                              # SHIPPING_PROVIDER=rajaongkir-mock
  ```

  - `SECURITY_CSRF_ENABLED=true` must be on: with `false` (the value in the current local
    `toko-api/.env`) the API never sets the `X-CSRF-Token` cookie, and the UI refuses to submit
    register and login ("CSRF token cookie (X-CSRF-Token) is missing after bootstrap").
  - `PAYMENT_PROVIDER=stub` is now optional for `POST /checkout`: without a provider the order is
    still placed, just without a payment intent. It is still required for steps 7 and `7a`
    (payment intent and webhook) and for a non-empty `paymentUrl`. The stub issues an intent
    without any external call.
  - `MIDTRANS_SERVER_KEY` only matters for step 7: it is the server key the payment webhook
    signature is computed with. If the spec has no `PLAYWRIGHT_MIDTRANS_SERVER_KEY`, steps 7 and
    `7a` are skipped.
  - If something else already owns `:8080`, use the port in `toko-api/.env` (`PORT`, e.g. `58081`)
    for both the frontend and Playwright, as below.

- The frontend, pointed at that API with MSW off (or let the Playwright `webServer` start it, since
  it reuses a running server and inherits `NEXT_PUBLIC_API_URL`):

  ```bash
  NEXT_PUBLIC_API_MOCKING=false NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1 pnpm dev
  ```

### Run

```bash
cd toko
NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1 \
PLAYWRIGHT_MIDTRANS_SERVER_KEY=e2e-local-webhook-key \
pnpm exec playwright test -c playwright.real-api.config.ts --project=chromium-real-api \
  tests/e2e/order-flow-real-api.spec.ts
```

Replace `8080` with your API port. `PLAYWRIGHT_MIDTRANS_SERVER_KEY` must equal the API's
`MIDTRANS_SERVER_KEY`; leave it unset to skip the webhook step. `NEXT_PUBLIC_TENANT_ID` is
forwarded as `X-Tenant-ID` when set.

Notes:

- The spec runs with service workers blocked. `public/sw.js` answers page loads cache-first, so a
  reload of `/checkout/review` can return a stale, never-hydrated snapshot.
- With `PAYMENT_PROVIDER=stub` the checkout response carries a gateway URL
  (`app.sandbox.midtrans.com`), and the app navigates there. The spec replaces only that third-party
  host with a placeholder page and then opens the review page itself.
- The webhook is signed as Midtrans documents it: `signature_key` is the plain SHA-512 hex digest
  (not an HMAC) of `order_id + status_code + gross_amount + serverKey`.

### One-command run (local reproduction of the CI job)

`scripts/ci/real-api-e2e.sh` is the whole `Real-API E2E` GitHub job
(`.github/workflows/real-api-e2e.yml`) and runs the same way locally:

```bash
cd toko
DATABASE_URL=postgres://postgres:postgres@localhost:5432/toko?sslmode=disable \
  scripts/ci/real-api-e2e.sh
```

It migrates the database (`go run ./cmd/migrate up` in `../toko-api`), builds `toko-api` from
source, starts it with the env the spec needs (CSRF on, `PAYMENT_PROVIDER=stub`,
`rajaongkir-mock` shipping, raised rate limits, sweeper off, a test `MIDTRANS_SERVER_KEY` that the
spec also gets as `PLAYWRIGHT_MIDTRANS_SERVER_KEY`), waits for `/health/live`, then runs
`pnpm e2e:real-api tests/e2e/order-flow-real-api.spec.ts`. The Playwright `webServer` starts
`pnpm dev` on `WEB_PORT` with its own Next `distDir`, so it does not fight a running `next dev`.

- **It modifies the target database**: `DATABASE_URL` is migrated and receives test users and
  orders. With the value above that is your local development database.
- Local defaults: API on `:58082`, web on `:3100`, Redis DB index `/3`
  (`REDIS_URL=redis://localhost:6379/3`), `NEXT_DIST_DIR=.next-real-api-e2e` (git-ignored), API log
  at `${RUNNER_TEMP:-/tmp}/toko-api.log` (`API_LOG`). Your own API on `:58081` and `next dev` on
  `:3000` can keep running. CI uses `:8080`, `:3000`, Redis `/0` and `.next`.
- Overrides: `TOKO_API_DIR` (default `../toko-api`), `API_PORT`, `WEB_PORT`, `REDIS_URL`,
  `MIDTRANS_KEY`, `SPEC`, `API_LOG`, `NEXT_DIST_DIR`. `API_PORT` 8080/58081 and `WEB_PORT` 3000 are
  refused unless `ALLOW_LOCAL_PORTS=1`.
- It exits `2` without doing anything if `API_PORT` or `WEB_PORT` is already listening (for
  example a second run while the first is still up).
- Next may rewrite `tsconfig.json` and `next-env.d.ts` for a custom `distDir`; the script snapshots
  both, restores them on exit, and fails if they are still modified afterwards. The API is stopped
  on exit.

`pnpm api:drift` (`scripts/check-openapi-drift.sh`) fails when `openapi.yaml` differs from
`$TOKO_API_DIR/openapi.yaml` (default `../toko-api`); fix it with
`pnpm api:sync && pnpm api:generate`.

### CI job and cross-repo change order

Cross-repo change order: push and merge the `toko-api` change first. This job checks out
`toko-api` at `api_ref`; when empty it uses a `toko-api` branch with the same name as this PR's
head branch if one exists remotely, else `main`. `toko-api`'s remote currently has only `main`,
`codex/*` and `feat/contract-sync-2026-07-25`, so a `toko` PR that depends on a `toko-api` branch
that is not pushed (or on `main` lacking the change) stays red until that backend change lands;
the frontend PR must also contain the `pnpm api:sync` commit or `api:drift` fails.

The job runs on `pull_request` and on `workflow_dispatch` (input `api_ref`, empty = the automatic
choice above), with Postgres 16 and Redis 7 services. It runs `pnpm api:drift`, `pnpm api:check`
and `scripts/ci/real-api-e2e.sh`, and uploads `playwright-report`, `test-results` and the API log.

## Test Coverage

The visual tests cover:

### Homepage & Product Discovery

- Homepage with products
- Product listing page
- Product detail page

### Authentication Flow

- Login page
- Register page
- Login error states

### Cart Flow

- Empty cart
- Cart with items

### Checkout Flow (Authenticated)

- Address selection step
- Shipping options step
- Payment method step
- Order review step

### Account & Orders (Authenticated)

- Order history
- Profile page
- Address management

### Search & Filter

- Search results
- Category pages

### Responsive Design

- Mobile (375x667)
- Tablet (768x1024)
- Desktop (1920x1080)

### Error States

- 404 page
- Empty category

## Screenshots

Screenshots are saved to:

```
test-results/screenshots/real-api/
```

Each test captures a full-page screenshot with a descriptive name (e.g., `01-homepage.png`, `08-checkout-address.png`).

## Configuration

### Environment Variables

| Variable                  | Default                        | Description            |
| ------------------------- | ------------------------------ | ---------------------- |
| `PLAYWRIGHT_BASE_URL`     | `http://localhost:3000`        | Frontend URL           |
| `NEXT_PUBLIC_API_URL`     | `http://localhost:8080/api/v1` | Backend API URL        |
| `PLAYWRIGHT_REAL_API_URL` | `http://localhost:8080/api/v1` | Real API URL for tests |

The manual values above use `58081` to match the repository's current local
API configuration; replace it with the `PORT` value in `toko-api/.env`.

### Playwright Projects

The following projects are configured in `playwright.config.ts`:

| Project                | Description                   |
| ---------------------- | ----------------------------- |
| `chromium`             | Standard Chromium tests       |
| `chromium-visual`      | Visual tests with screenshots |
| `chromium-real-api`    | Tests against real API        |
| `mobile-chrome-visual` | Mobile viewport visual tests  |
| `mobile-safari-visual` | iPhone Safari visual tests    |
| `tablet-visual`        | iPad visual tests             |

## Writing New Visual Tests

1. Add a new test in `visual-real-api.spec.ts`
2. Use the `takeScreenshot(page, name)` helper
3. Use `test.use({ authenticatedUser: true })` for authenticated tests
4. Run with `pnpm e2e:visual:real-api`

## CI/CD Integration

For CI, add to your workflow:

```yaml
- name: Start toko-api
  run: |
    cd toko-api
    docker-compose up -d
    make migrate-up
    air &
    sleep 10

- name: Start frontend
  run: |
    cd toko
    NEXT_PUBLIC_API_MOCKING=false NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1 pnpm dev &
    sleep 15

- name: Run visual tests
  run: |
    cd toko
    pnpm e2e:visual:real-api

- name: Upload screenshots
  uses: actions/upload-artifact@v4
  with:
    name: visual-test-screenshots
    path: toko/test-results/screenshots/real-api/
```
