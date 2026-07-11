export interface PlatformConfig {
  brand: {
    name: string;
    tagline: string;
    logoEmoji: string;
    primaryColor: string;
    accentColor?: string;
    domain: string;
  };
  fees: {
    tradeFeeBps: number;
    creationFeeSol: number;
    feeRecipient: string;
  };
  bondingCurve: {
    virtualSolReserves: number;
    virtualTokenReserves: number;
    realTokenReserves: number;
    tokenTotalSupply: number;
    graduationMarketCapUsd: number;
  };
  network: {
    cluster: "devnet" | "mainnet-beta" | "testnet";
    rpcUrl: string;
    programId: string;
  };
  features: {
    enableComments: boolean;
    enableLiveChat: boolean;
    requireAgeVerification: boolean;
    maintenanceMode: boolean;
    enableBots?: boolean;
    enableReferrals?: boolean;
    enableAiInsights?: boolean;
  };
  admin: {
    password: string;
    moderationEnabled: boolean;
  };
}

export interface TokenSocials {
  website?: string;
  twitter?: string;
  telegram?: string;
  discord?: string;
}

export interface Token {
  mint: string;
  name: string;
  symbol: string;
  description: string;
  imageUrl: string;
  bannerUrl?: string;
  creator: string;
  createdAt: number;
  virtualSolReserves: number;
  virtualTokenReserves: number;
  realSolReserves: number;
  realTokenReserves: number;
  complete: boolean;
  marketCapUsd: number;
  priceSol: number;
  volume24h: number;
  replies: number;
  change24h?: number;
  liquidityUsd?: number;
  holders?: number;
  txns24h?: number;
  verified?: boolean;
  socials?: TokenSocials;
  lpLocked?: number;
  renounced?: boolean;
  featured?: boolean;
  tags?: string[];
  communityScore?: number;
  likes?: number;
  botGenerated?: boolean;
  aiSummary?: string;
}

export interface Comment {
  id: string;
  mint: string;
  author: string;
  text: string;
  createdAt: number;
  likes?: number;
}

export interface Trade {
  id: string;
  mint: string;
  type: "buy" | "sell";
  amount: number;
  priceSol: number;
  marketCapUsd: number;
  wallet: string;
  signature?: string;
  createdAt: number;
}

export interface NotificationItem {
  id: string;
  type: "launch" | "trade" | "graduate" | "alert" | "system";
  title: string;
  body: string;
  href?: string;
  createdAt: number;
  read: boolean;
}

export interface UserProfile {
  wallet: string;
  displayName?: string;
  bio?: string;
  avatarUrl?: string;
  reputation: number;
  referralCode: string;
  watchlist: string[];
  createdAt: number;
}

export type SortOption =
  | "new"
  | "market_cap"
  | "volume"
  | "trending"
  | "gainers"
  | "losers"
  | "holders";

export type FeedTab =
  | "all"
  | "new"
  | "graduating"
  | "graduated"
  | "verified"
  | "featured";
