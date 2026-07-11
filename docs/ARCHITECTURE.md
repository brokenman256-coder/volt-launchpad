# VOLT Architecture

Premium Solana memecoin launch lab — original brand, UI, and codebase.

## Stack (current production web)

| Layer | Choice |
|-------|--------|
| Frontend | Next.js 16 App Router, React 19, Tailwind 4 |
| Wallets | Solana Wallet Adapter (Phantom, Solflare; extensible) |
| State | In-process memory store (Vercel-friendly demo) |
| Curve | Constant-product virtual AMM bonding curve |
| Art | Deterministic SVG meme engine (`src/lib/meme-art.ts`) |
| Bots | `src/lib/bots/memecoin-bot.ts` + `POST /api/bots/launch` |

## Target enterprise backend (documented schema)

```
services/
  api/          NestJS or Express — REST + WebSocket
  indexer/      Solana tx listener
  workers/      queue (BullMQ/Redis) for bots, emails, AI
  admin/        RBAC admin BFF
prisma/
  schema.prisma PostgreSQL
```

### Core tables (Prisma-oriented)

- `User` — wallet, reputation, referralCode, roles
- `Token` — mint, metadata, curve state, graduation, verified
- `Trade` — buy/sell, amounts, signatures
- `Comment` / `Reaction` / `Poll`
- `Holding` — wallet × mint balances
- `Notification`
- `Referral` / `Commission`
- `ModerationReport` / `AuditLog`
- `PlatformConfig`

## Bonding curve

- Virtual SOL/token reserves seed the curve
- Buy/sell quotes fee in bps
- Graduation when `marketCapUsd >= graduationMarketCapUsd`
- Graduated pairs appear on DexScreener-style table

## Security (implemented + roadmap)

**Implemented**
- Wallet-signed create/trade payments (devnet-ready)
- Signature verification hooks
- Image size limits on upload
- Admin password gate for bots when configured

**Roadmap**
- Redis rate limits, CSRF, WAF, anomaly detection
- On-chain program (Anchor) for custody-free curves
- PostgreSQL persistence, encrypted secrets (KMS)

## Deploy

```bash
npm install
npm run build
npm start
# or: vercel deploy
```

Env: see `.env.example`
