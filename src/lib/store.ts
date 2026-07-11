import { readFileSync } from "fs";
import path from "path";
import type {
  Comment,
  NotificationItem,
  PlatformConfig,
  SortOption,
  Token,
  Trade,
  UserProfile,
} from "./types";
import seedTokens from "./seed-tokens";
import { coinAvatarUrl } from "./avatar";
import { getBuyQuote, getMarketCapUsd, getSellQuote } from "./bonding-curve";
import { generateBotTokens } from "./bots/memecoin-bot";

const CONFIG_PATH = path.join(process.cwd(), "config", "platform.json");

type MemoryStore = {
  tokens: Token[];
  comments: Comment[];
  trades: Trade[];
  notifications: NotificationItem[];
  profiles: Record<string, UserProfile>;
  config: PlatformConfig | null;
};

function getMemoryStore(): MemoryStore {
  const g = globalThis as typeof globalThis & { __voltStore?: MemoryStore };
  if (!g.__voltStore) {
    g.__voltStore = {
      tokens: [...(seedTokens as Token[])],
      comments: [],
      trades: seedSyntheticTrades(seedTokens as Token[]),
      notifications: seedNotifications(seedTokens as Token[]),
      profiles: {},
      config: null,
    };
  }
  return g.__voltStore;
}

function seedSyntheticTrades(tokens: Token[]): Trade[] {
  const trades: Trade[] = [];
  const top = tokens.slice(0, 30);
  for (let i = 0; i < 40; i++) {
    const t = top[i % top.length];
    trades.push({
      id: `seed_t_${i}`,
      mint: t.mint,
      type: i % 3 === 0 ? "sell" : "buy",
      amount: 0.1 + (i % 9) * 0.35,
      priceSol: t.priceSol,
      marketCapUsd: t.marketCapUsd,
      wallet: t.creator,
      createdAt: Date.now() - i * 18000,
    });
  }
  return trades;
}

function seedNotifications(tokens: Token[]): NotificationItem[] {
  const n: NotificationItem[] = [
    {
      id: "n0",
      type: "system",
      title: "Welcome to VOLT",
      body: "Fair launches. Transparent curves. DEX graduation.",
      href: "/",
      createdAt: Date.now(),
      read: false,
    },
  ];
  tokens.slice(0, 5).forEach((t, i) => {
    n.push({
      id: `n_launch_${i}`,
      type: "launch",
      title: `New launch: $${t.symbol}`,
      body: t.name,
      href: `/coin/${t.mint}`,
      createdAt: Date.now() - i * 60000,
      read: false,
    });
  });
  tokens.filter((t) => t.complete).slice(0, 3).forEach((t, i) => {
    n.push({
      id: `n_grad_${i}`,
      type: "graduate",
      title: `$${t.symbol} graduated`,
      body: "Liquidity seeded · now on open market",
      href: `/coin/${t.mint}`,
      createdAt: Date.now() - i * 120000,
      read: false,
    });
  });
  return n;
}

export function getConfig(): PlatformConfig {
  const mem = getMemoryStore();
  if (mem.config) return mem.config;
  const base = JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as PlatformConfig;
  if (process.env.ADMIN_PASSWORD) base.admin.password = process.env.ADMIN_PASSWORD;
  if (process.env.FEE_RECIPIENT) base.fees.feeRecipient = process.env.FEE_RECIPIENT;
  mem.config = base;
  return base;
}

export function getAllTokens(sort: SortOption = "new"): Token[] {
  const tokens = [...getMemoryStore().tokens];
  switch (sort) {
    case "market_cap":
      return tokens.sort((a, b) => b.marketCapUsd - a.marketCapUsd);
    case "volume":
      return tokens.sort((a, b) => b.volume24h - a.volume24h);
    case "gainers":
      return tokens.sort((a, b) => (b.change24h ?? 0) - (a.change24h ?? 0));
    case "losers":
      return tokens.sort((a, b) => (a.change24h ?? 0) - (b.change24h ?? 0));
    case "holders":
      return tokens.sort((a, b) => (b.holders ?? 0) - (a.holders ?? 0));
    case "trending":
      return tokens.sort(
        (a, b) =>
          b.volume24h * (1 + Math.max(0, b.change24h ?? 0) / 50) -
          a.volume24h * (1 + Math.max(0, a.change24h ?? 0) / 50),
      );
    case "new":
    default:
      return tokens.sort((a, b) => b.createdAt - a.createdAt);
  }
}

export function getToken(mint: string) {
  return getMemoryStore().tokens.find((t) => t.mint === mint);
}

export function getComments(mint?: string) {
  const all = getMemoryStore().comments;
  if (!mint) return all;
  return all.filter((c) => c.mint === mint);
}

export function getTrades(mint?: string) {
  const all = getMemoryStore().trades;
  if (!mint) return all;
  return all.filter((t) => t.mint === mint);
}

export function getNotifications() {
  return getMemoryStore().notifications;
}

export function getPlatformStats() {
  const tokens = getMemoryStore().tokens;
  const volume = tokens.reduce((s, t) => s + t.volume24h, 0);
  const mcap = tokens.reduce((s, t) => s + t.marketCapUsd, 0);
  return {
    tokens: tokens.length,
    volume24h: volume,
    marketCap: mcap,
    graduated: tokens.filter((t) => t.complete).length,
    verified: tokens.filter((t) => t.verified).length,
    holders: tokens.reduce((s, t) => s + (t.holders ?? 0), 0),
    txns24h: tokens.reduce((s, t) => s + (t.txns24h ?? 0), 0),
  };
}

export function createToken(input: {
  name: string;
  symbol: string;
  description: string;
  imageUrl: string;
  creator: string;
  website?: string;
  twitter?: string;
  telegram?: string;
  discord?: string;
  verified?: boolean;
}): Token {
  const mem = getMemoryStore();
  const symbol = input.symbol.toUpperCase().slice(0, 10);
  const mint = `volt_${Date.now()}_${symbol.toLowerCase()}`;
  const t: Token = {
    mint,
    name: input.name,
    symbol,
    description: input.description || "Fair launch on VOLT · Solana bonding curve",
    imageUrl: input.imageUrl || coinAvatarUrl(mint, symbol),
    creator: input.creator,
    createdAt: Date.now(),
    virtualSolReserves: 30,
    virtualTokenReserves: 1073000000,
    realSolReserves: 0,
    realTokenReserves: 793100000,
    complete: false,
    marketCapUsd: 420,
    priceSol: 3e-8,
    volume24h: 0,
    replies: 0,
    change24h: 0,
    liquidityUsd: 80,
    holders: 1,
    txns24h: 0,
    verified: Boolean(input.verified),
    renounced: true,
    featured: false,
    tags: ["new", "community"],
    communityScore: 50,
    likes: 0,
    botGenerated: false,
    socials: {
      website: input.website,
      twitter: input.twitter,
      telegram: input.telegram,
      discord: input.discord,
    },
    aiSummary: `${input.name} ($${symbol}) is a newly launched community token on VOLT with a transparent bonding curve and fair access for all traders.`,
  };
  mem.tokens.unshift(t);
  mem.notifications.unshift({
    id: `n_${Date.now()}`,
    type: "launch",
    title: `New launch: $${symbol}`,
    body: input.name,
    href: `/coin/${mint}`,
    createdAt: Date.now(),
    read: false,
  });
  return t;
}

export function updateConfig(c: PlatformConfig) {
  getMemoryStore().config = c;
  return c;
}

export function addComment(
  mint: string,
  author: string,
  text: string,
): Comment {
  const mem = getMemoryStore();
  const c: Comment = {
    id: `c_${Date.now()}`,
    mint,
    author,
    text,
    createdAt: Date.now(),
    likes: 0,
  };
  mem.comments.unshift(c);
  const token = mem.tokens.find((t) => t.mint === mint);
  if (token) token.replies = (token.replies ?? 0) + 1;
  return c;
}

export function executeBuy(
  mint: string,
  amount: number,
  wallet: string,
  signature?: string,
): { token: Token; tokensOut: number; fee: number; trade: Trade } | null {
  const mem = getMemoryStore();
  const token = mem.tokens.find((t) => t.mint === mint);
  if (!token) return null;

  const config = getConfig();
  const quote = getBuyQuote(
    amount,
    token.virtualSolReserves,
    token.virtualTokenReserves,
    config.fees.tradeFeeBps,
  );

  token.virtualSolReserves = quote.newVirtualSol;
  token.virtualTokenReserves = quote.newVirtualToken;
  token.realSolReserves += amount - quote.fee;
  token.volume24h += amount;
  token.marketCapUsd = getMarketCapUsd(
    token.virtualSolReserves,
    token.virtualTokenReserves,
  );
  token.priceSol =
    token.virtualSolReserves / Math.max(token.virtualTokenReserves, 1);
  token.holders = (token.holders ?? 1) + (Math.random() > 0.7 ? 1 : 0);
  token.txns24h = (token.txns24h ?? 0) + 1;
  token.change24h = (token.change24h ?? 0) + 0.4;
  token.liquidityUsd = (token.liquidityUsd ?? 0) + amount * 80;

  if (token.marketCapUsd >= config.bondingCurve.graduationMarketCapUsd) {
    token.complete = true;
    token.lpLocked = 95;
    mem.notifications.unshift({
      id: `grad_${Date.now()}`,
      type: "graduate",
      title: `$${token.symbol} graduated`,
      body: "Liquidity seeded to open market",
      href: `/coin/${mint}`,
      createdAt: Date.now(),
      read: false,
    });
  }

  const trade: Trade = {
    id: `t_${Date.now()}`,
    mint,
    type: "buy",
    amount,
    priceSol: token.priceSol,
    marketCapUsd: token.marketCapUsd,
    wallet,
    signature,
    createdAt: Date.now(),
  };
  mem.trades.unshift(trade);
  return { token, tokensOut: quote.tokensOut, fee: quote.fee, trade };
}

export function executeSell(
  mint: string,
  amount: number,
  wallet: string,
  signature?: string,
): { token: Token; solOut: number; fee: number; trade: Trade } | null {
  const mem = getMemoryStore();
  const token = mem.tokens.find((t) => t.mint === mint);
  if (!token) return null;

  const config = getConfig();
  const quote = getSellQuote(
    amount,
    token.virtualSolReserves,
    token.virtualTokenReserves,
    config.fees.tradeFeeBps,
  );

  token.virtualSolReserves = quote.newVirtualSol;
  token.virtualTokenReserves = quote.newVirtualToken;
  token.volume24h += quote.solOut;
  token.marketCapUsd = Math.max(
    100,
    getMarketCapUsd(token.virtualSolReserves, token.virtualTokenReserves),
  );
  token.priceSol =
    token.virtualSolReserves / Math.max(token.virtualTokenReserves, 1);
  token.txns24h = (token.txns24h ?? 0) + 1;
  token.change24h = (token.change24h ?? 0) - 0.3;

  const trade: Trade = {
    id: `t_${Date.now()}`,
    mint,
    type: "sell",
    amount,
    priceSol: token.priceSol,
    marketCapUsd: token.marketCapUsd,
    wallet,
    signature,
    createdAt: Date.now(),
  };
  mem.trades.unshift(trade);
  return { token, solOut: quote.solOut, fee: quote.fee, trade };
}

/** Bot endpoint: inject N new legitimate memecoins */
export function runLaunchBot(count = 5): Token[] {
  const mem = getMemoryStore();
  const batch = generateBotTokens(count + mem.tokens.length).slice(0, count);
  // re-key mints to be unique
  const created = batch.map((t, i) => {
    const mint = `volt_bot_${Date.now()}_${i}_${t.symbol.toLowerCase()}`;
    return {
      ...t,
      mint,
      createdAt: Date.now() - i * 1000,
      botGenerated: true,
    };
  });
  mem.tokens.unshift(...created);
  created.forEach((t) => {
    mem.notifications.unshift({
      id: `bot_${t.mint}`,
      type: "launch",
      title: `Bot launch: $${t.symbol}`,
      body: t.name,
      href: `/coin/${t.mint}`,
      createdAt: Date.now(),
      read: false,
    });
  });
  return created;
}

export function getOrCreateProfile(wallet: string): UserProfile {
  const mem = getMemoryStore();
  if (!mem.profiles[wallet]) {
    mem.profiles[wallet] = {
      wallet,
      reputation: 100,
      referralCode: wallet.slice(0, 6).toUpperCase(),
      watchlist: [],
      createdAt: Date.now(),
    };
  }
  return mem.profiles[wallet];
}
