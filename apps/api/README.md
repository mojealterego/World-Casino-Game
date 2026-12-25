# Neuro-Synapse API

Fastify HTTP API and Socket.IO real-time transport for the shared deterministic game engine.

## Runtime boundary

This backend currently supports **virtual NeuroChips only**. Real-money modes are deliberately rejected during configuration because payment processing, KYC/AML, verified geolocation, operator licence checks, cross-operator exclusion checks and jurisdiction-specific integrations are not implemented. Do not remove this startup gate to launch real-money play.

The API does not accept a client-supplied result, balance, nonce, server seed, age or jurisdiction as authoritative data. It obtains the active fairness seed and nonce from PostgreSQL, runs the shared engine on the server and persists the result, wallet ledger, inventory, idempotency response and realtime outbox record in one PostgreSQL transaction.

## Local setup

Run these commands from the repository root with Node 24.x or 26.x and pnpm 11:

```bash
cp .env.example .env
pnpm install
docker compose up -d postgres redis
pnpm --filter @neuro/api db:migrate
pnpm dev:api
```

The example JWT and seed-encryption keys are public local-development values. Production configuration rejects them. Before deploying, generate independent values, for example:

```bash
openssl rand -base64 48
openssl rand -base64 32
```

Set the first value as `JWT_SECRET`, the second as `SEED_ENCRYPTION_KEY`, and set `DATABASE_SSL=true`. Production also requires a `rediss://` Redis URL and HTTPS-only values in `CORS_ORIGIN`. Configure a PostgreSQL connection URL that uses verified TLS and keep its CA trust chain available to Node.js. Do not append SSL query parameters to `DATABASE_URL`; use `DATABASE_SSL=true` so the application and Drizzle CLI share the same verified-TLS setting. Do not expose PostgreSQL or Redis directly to the public internet. The Socket.IO Redis adapter uses the same TLS-protected Redis deployment; protect its pub/sub credentials and network path because the adapter channel is trusted infrastructure, not an end-to-end encrypted client channel.

The application loads `.env` from `apps/api` first and then the repository root, independent of the command's working directory. Existing process variables take precedence. The API binds to `127.0.0.1` by default. For testing on a physical phone, set `HOST=0.0.0.0` and set `EXPO_PUBLIC_API_URL` to the development machine's LAN address; allow the API port only on the trusted local network. Set an independent `METRICS_TOKEN` of at least 32 characters (for example `openssl rand -base64 48`) to enable `/internal/metrics`; otherwise the endpoint is hidden (404).

## HTTP endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health/live` | Process liveness |
| GET | `/health/ready` | PostgreSQL and Redis readiness |
| GET | `/internal/metrics` | Aggregate API latency p50/p95/p99, event-loop delay, memory and dependency-pool metrics (requires `x-metrics-token`) |
| POST | `/v1/auth/register` | Create a social account, virtual wallet and fairness session |
| POST | `/v1/auth/login` | Start a new persisted session and revoke the previous one |
| POST | `/v1/auth/logout` | Revoke the current session |
| GET | `/v1/me` | Account and virtual wallet |
| GET | `/v1/fairness` | Active commitment and revealed seeds |
| POST | `/v1/fairness/client-seed` | Rotate client/server seed session and reveal the prior seed |
| POST | `/v1/games/neuro-cascade/spin` | Server-resolved Neuro-Cascade round |
| POST | `/v1/games/quantum-roulette/spin` | Server-resolved Quantum Roulette round |
| POST | `/v1/games/synapse-crash/auto-bet` | Single server-resolved automatic Crash round |
| GET | `/v1/games/synapse-crash/live` | Current shared live Crash round and public state |
| GET | `/v1/games/synapse-crash/history` | Latest 50 Crash bets for the authenticated player |
| POST | `/v1/games/synapse-crash/live/bet` | Place and reserve a stake in the current shared round |
| POST | `/v1/games/synapse-crash/live/cashout` | Settle one live Crash bet using its scoped cashout token |
| POST | `/v1/games/neural-cases/open` | Server-resolved case opening and inventory award |
| GET | `/v1/games/history` | Latest 50 game rounds |
| GET | `/v1/inventory` | Latest 100 inventory items |
| GET/PATCH | `/v1/player-controls` | Player limits and self-exclusion |

Every state-changing game request must contain a unique `idempotencyKey`. Reusing the same key with the same operation and request returns the committed response; reusing it for different input returns a conflict.

## Socket.IO contract

Connect using the JWT in the Socket.IO `auth` object:

```ts
const socket = io(API_URL, {
  auth: { token },
  transports: ['websocket', 'polling']
});
```

Subscribe to the public Crash room:

```ts
socket.emit('game:subscribe', 'synapse-crash', (ack) => {
  if (!ack.ok) {
    // Handle ack.code.
  }
});
```

Live Crash state is broadcast to authenticated sockets subscribed to that room:

```ts
socket.on('crash:state', (state) => {
  // Render the server-authoritative phase, multiplier and public commitment.
});
```

Place live bets and request manual cashout through HTTP, never through Socket.IO. The bet response contains a short-lived `cashoutToken` scoped to that single `betId`. Store it securely with the bet locally. The token can settle only that bet and remains valid if the gameplay session expires or is revoked; it does not authorize account access or new wagers. The server redacts it from request logs. Auto-cashout is processed by the server coordinator and does not depend on the client staying connected.

For `game:result`, the client must first persist the event in its local store and deduplicate by `eventId`, then acknowledge:

```ts
socket.on('game:result', async (event, acknowledge) => {
  await persistGameEventOnce(event.eventId, event.result);
  acknowledge({ eventId: event.eventId, persisted: true });
});
```

The transactional outbox retries unacknowledged events. Delivery is at-least-once, not exactly-once; clients must make persistence idempotent. A duplicate event has the same `eventId`. Game results are emitted only to the authenticated user's subscribed session-specific game room. Socket.IO is used for read-only live state and result delivery; wager placement and settlement are authenticated or capability-authorized HTTP commands.

## Database lifecycle

- `pnpm --filter @neuro/api db:generate` creates a migration from schema changes.
- `pnpm --filter @neuro/api db:migrate` applies committed migrations.
- `pnpm --filter @neuro/api db:push` is intended for local development only; production changes must use reviewed migrations.
- Migration history is in `drizzle/`, with one journal entry and one versioned snapshot per migration.

## Checks

From the repository root:

```bash
pnpm --filter @neuro/shared build
pnpm --filter @neuro/game-engine build
pnpm --filter @neuro/api typecheck
pnpm --filter @neuro/game-engine test
pnpm --filter @neuro/api test
pnpm --filter @neuro/api build
```

The API unit tests cover seed encryption, password hashing, deterministic request hashing and virtual-wallet settlement. Database concurrency and Socket.IO multi-node behavior still require integration tests against ephemeral PostgreSQL and Redis instances.

## Known scope limits

- Live Synapse Crash now has persisted shared rounds, database-backed coordinator leases, transactional stake debits and payouts, manual and automatic cashout, and a dedicated per-player history endpoint. Live Crash uses its own global round commitment: `SHA-256(protocolVersion + ":" + serverSeed + ":" + publicSalt)` with the version persisted in each round; after the crash, clients can recompute that commitment and then verify the crash point with the shared engine's HMAC derivation; it does not consume each player's personal seed-session nonce. Live stake and payout ledger entries carry a unique reference to the persisted Crash bet. The scoped cashout capability is valid for 10 minutes, exceeding the maximum 10,000x round duration. Integration/concurrency tests against PostgreSQL and multi-node Socket.IO are still required.
- Daily loss accounting currently uses UTC calendar days. Any regulated deployment needs the relevant jurisdiction's authoritative day boundary and rule set.
- Continuous play time is persisted independently of JWT sessions. Re-login does not reset the clock; it resets only after 15 minutes without a successful game round. The birth date is a self-declared registration attribute in this social-only build, not a verified KYC age assertion.
- Game history is capped at 50 recent rounds and inventory at 100 items; cursor pagination is not implemented.
- Email verification, password recovery, account deletion, audit export, fraud/AML workflows and external player-exclusion integrations are outside this backend increment.
