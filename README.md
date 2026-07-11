# VOLT — Solana Memecoin Launch Lab

**Where memes become markets.**

Original, enterprise-grade launchpad UI and architecture for fair Solana token launches with bonding curves, verified projects, Dex-style graduation, and culture-native meme art bots.

> Not affiliated with any third-party launchpad brand. 100% original product design and codebase.

## Features

- **Premium dark glass UI** — gradients, blur panels, motion, mobile-first nav
- **Wallet auth** — Phantom & Solflare (Wallet Adapter; ready for more wallets)
- **Launchpad feed** — trending, new, almost-DEX, graduated, verified, featured
- **DEX screener table** — price, 24h, volume, liquidity, holders, safety tags
- **Create flow** — logo upload, socials → verified badge, fee estimate
- **Bonding curve trading** — buy/sell quotes, graduation at target mcap
- **Leaderboards** — mcap / volume / gainers / holders
- **Profiles & notifications**
- **Launch bots** — spawn legitimate-looking memecoins with **original SVG meme art** (frogs, doges, cats, rockets, aliens…)

## Quick start

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000

### Spawn bot memecoins

```bash
curl -X POST http://localhost:3000/api/bots/launch \
  -H 'Content-Type: application/json' \
  -d '{"count":10}'
```

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Local development |
| `npm run build` | Production build |
| `npm start` | Start production server |
| `npm run bot:seed` | Bot usage helper |

## Docs

- [Architecture](./docs/ARCHITECTURE.md)
- [Enterprise roadmap](./docs/ENTERPRISE_ROADMAP.md)

## Env

See `.env.example` for RPC, cluster, fee recipient, admin password.

## License

Proprietary — all rights reserved for the project owner.
