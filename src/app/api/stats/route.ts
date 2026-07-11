import { NextResponse } from "next/server";
import { getAllTokens, getPlatformStats, getTrades } from "@/lib/store";

export async function GET() {
  const stats = getPlatformStats();
  const trending = getAllTokens("trending").slice(0, 10);
  const gainers = getAllTokens("gainers").slice(0, 5);
  const losers = getAllTokens("losers").slice(0, 5);
  const graduated = getAllTokens("market_cap").filter((t) => t.complete).slice(0, 10);
  const recentTrades = getTrades().slice(0, 20);

  return NextResponse.json({
    stats,
    trending,
    gainers,
    losers,
    graduated,
    recentTrades,
  });
}
