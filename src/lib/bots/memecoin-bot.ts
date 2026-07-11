/**
 * VOLT Launch Bots — generate legitimate-looking memecoins with original meme art,
 * socials, descriptions, and realistic market metrics.
 */
import type { Token } from "../types";
import { memeAvatarDataUrl, memeBannerDataUrl } from "../meme-art";

const PREFIX = [
  "Baby", "Based", "Mega", "Turbo", "Quantum", "Cosmic", "Neon", "Dark", "Golden",
  "Cyber", "Super", "Ultra", "Giga", "Hyper", "Pixel", "Atomic", "Solar", "Lunar",
  "Shadow", "Holy", "Spicy", "Chad", "Sigma", "Omega", "Nano", "Retro", "Vintage",
  "Frozen", "Burning", "Silent", "Loud", "Magic", "Lucky", "Cursed", "Blessed",
];

const CORE = [
  "Pepe", "Doge", "Shiba", "Cat", "Frog", "Ape", "Monkey", "Penguin", "Hamster",
  "Wojak", "Chad", "Goblin", "Dragon", "Phoenix", "Unicorn", "Whale", "Shark",
  "Banana", "Pizza", "Burger", "Taco", "Coffee", "Meme", "Coin", "Rocket", "Moon",
  "Hat", "Glasses", "Socks", "Bean", "Potato", "Pickle", "Snail", "Crab", "Owl",
];

const SUFFIX = [
  "Inu", "AI", "Fi", "Protocol", "DAO", "Labs", "Finance", "Network", "Coin",
  "Token", "Cash", "Gold", "Maxi", "King", "Queen", "Lord", "God", "X", "SOL",
  "2.0", "3.0", "Ultra", "Pro", "OG", "Classic", "Remastered",
];

const DESCS = [
  "Community-owned fair launch. No team allocation. Bonding curve → open market on graduation.",
  "The memecoin for degens who read the docs. Transparent curve, renounced mint, LP locked at grad.",
  "Born on VOLT. Built for culture. Zero tax after graduation. Just vibes and volume.",
  "A legitimate community experiment on Solana. Socials live. Chart clean. Join the mission.",
  "We ship memes and markets. Verified socials, clear roadmap, and a bonding curve you can audit.",
  "From zero to DEX in one curve. Fair buy pressure for everyone — no stealth launch snipes.",
  "Not financial advice — just the cleanest frog/doge/cat energy on Solana right now.",
  "Creator renounced. Liquidity graduates to open market. Trade carefully and DYOR.",
];

const TAGS = [
  ["meme", "community"],
  ["meme", "animal"],
  ["ai", "meme"],
  ["gaming", "meme"],
  ["culture", "solana"],
  ["defi", "meme"],
  ["art", "nft-culture"],
];

function h32(n: number): number {
  n = (n ^ 0xdeadbeef) >>> 0;
  n = Math.imul(n ^ (n >>> 16), 2246822507);
  n = Math.imul(n ^ (n >>> 13), 3266489909);
  return (n ^ (n >>> 16)) >>> 0;
}

function pseudoAddr(i: number): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let s = "";
  let n = h32(i * 9973 + 42);
  for (let k = 0; k < 44; k++) {
    n = h32(n + k);
    s += alphabet[n % alphabet.length];
  }
  return s;
}

function makeName(i: number): { name: string; symbol: string } {
  const a = PREFIX[i % PREFIX.length];
  const b = CORE[(i * 7) % CORE.length];
  const c = i % 4 === 0 ? " " + SUFFIX[(i * 3) % SUFFIX.length] : "";
  const name = `${a} ${b}${c}`.replace(/\s+/g, " ").trim();
  const symbol = (
    (a.slice(0, 1) + b.slice(0, 3) + (i % 36).toString(36)).toUpperCase()
  ).slice(0, 8);
  return { name, symbol };
}

export function generateBotTokens(count = 120): Token[] {
  const now = Date.now();
  const tokens: Token[] = [];

  for (let i = 0; i < count; i++) {
    const { name, symbol } = makeName(i);
    const mint = `volt_${i}_${symbol.toLowerCase()}`;
    const seed = mint;

    // Realistic market distribution
    const tier = i % 20;
    let mcap: number;
    if (tier === 0) mcap = 72000 + (i % 10) * 8000; // graduated
    else if (tier < 4) mcap = 35000 + (i % 15) * 2000; // almost graduating
    else if (tier < 10) mcap = 5000 + (i % 40) * 400;
    else mcap = 400 + (i % 80) * 60;

    const complete = mcap >= 69000;
    const verified = i % 5 === 0 || complete || i % 7 === 0;
    const change24h =
      Math.round((((h32(i) % 240) - 80) + (complete ? 20 : 0)) * 10) / 10;
    const volume24h =
      Math.round((2 + (i % 50) * 1.7 + (complete ? 55 : 0) + mcap / 8000) * 10) /
      10;
    const liquidityUsd = complete
      ? 15000 + (i % 40) * 2200
      : Math.round(200 + mcap * 0.12);
    const holders = 8 + (h32(i + 9) % 1200) + (complete ? 500 : 0);
    const featured = i < 6 || i === 12 || i === 24;
    const renounced = verified || i % 3 !== 0;

    const slug = symbol.toLowerCase();
    const socials = verified
      ? {
          website: i % 2 === 0 ? `https://${slug}.volt.community` : undefined,
          twitter: `https://x.com/${slug}volt`,
          telegram: i % 2 === 0 ? `https://t.me/${slug}volt` : undefined,
          discord: i % 4 === 0 ? `https://discord.gg/${slug}` : undefined,
        }
      : i % 6 === 0
        ? { twitter: `https://x.com/${slug}sol` }
        : undefined;

    tokens.push({
      mint,
      name,
      symbol,
      description: DESCS[i % DESCS.length],
      imageUrl: memeAvatarDataUrl(seed, symbol),
      bannerUrl: memeBannerDataUrl(seed, name),
      creator: pseudoAddr(i + 1000),
      createdAt: now - i * 52000 - (i % 40) * 1300,
      virtualSolReserves: 30 + mcap / 5000,
      virtualTokenReserves: 1_073_000_000 - i * 8000,
      realSolReserves: mcap / 9000,
      realTokenReserves: 793_100_000 - i * 4000,
      complete,
      marketCapUsd: complete ? Math.min(mcap, 180000) : mcap,
      priceSol: 3e-8 + mcap * 1.2e-12 + (i % 30) * 1e-10,
      volume24h,
      replies: (i * 17) % 340,
      change24h,
      liquidityUsd,
      holders,
      txns24h: 15 + (h32(i + 3) % 900),
      verified,
      renounced,
      lpLocked: complete ? 90 + (i % 10) : undefined,
      featured,
      tags: TAGS[i % TAGS.length],
      socials,
      communityScore: 40 + (h32(i) % 55),
      likes: (h32(i + 1) % 500),
      botGenerated: true,
    });
  }

  return tokens;
}

/** Continuous bot that can mint a fresh coin at runtime */
export function spawnBotCoin(index?: number): Token {
  const i = index ?? Date.now() % 100000;
  const batch = generateBotTokens(1);
  // regenerate with unique index
  const all = generateBotTokens(Math.max(i % 200, 1));
  return all[all.length - 1] ?? batch[0];
}
