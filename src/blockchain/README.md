# Blockchain Module

Records and verifies property transactions on-chain, and exposes RPC health/gas diagnostics.

**Base route:** `/api/blockchain` (JWT protected)

## Configuration

Environment variables (see `.env.example` / `BlockchainService.initializeConfig()`):

- `BLOCKCHAIN_ENABLED` (`true`/`false`) — master switch.
- `BLOCKCHAIN_RPC_URL` — primary RPC endpoint (**required when enabled**; service fails closed/disabled when missing).
- `BLOCKCHAIN_RPC_URLS` — optional comma-separated fallback RPC URLs.
- `BLOCKCHAIN_NETWORK` — network name (default `sepolia`).
- `BLOCKCHAIN_CONTRACT_ADDRESS` — contract address (EIP-55 validated at boot where configured).
- `BLOCKCHAIN_PRIVATE_KEY` — signer key for write operations.

Explorer base URL is derived from network/config for `explorer-link` responses.

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/record-transaction` | Record a completed transaction on blockchain |
| `POST` | `/verify-transaction` | Verify a transaction by blockchain hash |
| `GET` | `/explorer-link/:transactionHash` | Build explorer URL for a tx hash |
| `GET` | `/stats` | Blockchain transaction stats/metrics |
| `GET` | `/status` | Service status/config summary |
| `GET` | `/rpc/health` | RPC provider health summary |
| `POST` | `/rpc/health/check` | Trigger manual RPC health check |
| `GET` | `/rpc/gas-price` | Current gas price estimate (or graceful fallback) |

## Transaction lifecycle

1. **Eligible source transaction**: only `COMPLETED` transactions are accepted for recording (`ALLOWED_TRANSACTION_STATUSES`).
2. **Validation**: required fields (`transactionId`, `propertyId`, `buyerAddress`, `sellerAddress`, `amount`) are validated before chain interaction.
3. **Record**: service generates/uses transaction hash, submits/records on chain (when enabled/configured), and caches a record (`pending`/`confirmed`/`failed` status model).
4. **Verify**: `POST /verify-transaction` checks chain state/receipt for the provided hash and returns a verification result.
5. **Observe**: `GET /status` and `GET /stats` expose service state and recorded tx metrics.

## RPC health and failover

- Providers are tracked with health/latency/consecutive-failure state.
- Periodic health checks run every 30s (`@Cron(EVERY_30_SECONDS)`).
- On active-provider failure, service fails over to the next healthy provider.
- Gas price requests return a graceful fallback (`N/A`) when no healthy provider is available.

## Reconciliation guidance

Use this flow when a recording/verification result is uncertain:

1. Check service health: `GET /api/blockchain/status` and `GET /api/blockchain/rpc/health`.
2. Trigger a fresh RPC check: `POST /api/blockchain/rpc/health/check`.
3. Verify the transaction hash: `POST /api/blockchain/verify-transaction` with `{ "transactionHash": "0x..." }`.
4. If verified on-chain but local state is stale, re-read stats/status and reconcile the local transaction record via the normal transaction update flow.
5. If RPC is degraded/unhealthy, treat results as inconclusive (do not mark as confirmed) and retry after provider recovery.

## Concrete examples

```bash
# Record a completed transaction
curl -X POST http://localhost:3000/api/blockchain/record-transaction \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"transactionId":"...","propertyId":"...","buyerAddress":"0x...","sellerAddress":"0x...","amount":"100000"}'

# Verify by hash
curl -X POST http://localhost:3000/api/blockchain/verify-transaction \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"transactionHash":"0x..."}'
```

## Security/ops notes

- Keep private keys and RPC credentials in secrets/env only; never log them.
- Blockchain operations depend on network/RPC availability; handle degraded RPC as a retryable operational state.
- Explorer links are convenience only; verification should come from RPC/chain state.
