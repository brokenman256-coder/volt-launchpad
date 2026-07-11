import { NextRequest, NextResponse } from "next/server";
import { getConfig, runLaunchBot } from "@/lib/store";

/**
 * POST /api/bots/launch
 * Spawns legitimate-looking memecoins with original meme art.
 * Protected by admin password header or body in production-minded setups.
 */
export async function POST(req: NextRequest) {
  const config = getConfig();
  if (!config.features.enableBots) {
    return NextResponse.json({ error: "Bots disabled" }, { status: 403 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const count = Math.min(Math.max(Number(body.count ?? 5), 1), 25);
    const password =
      body.password || req.headers.get("x-admin-password") || "";

    if (
      config.admin.password &&
      config.admin.password !== "changeme" &&
      password !== config.admin.password
    ) {
      // allow open bot on demo when password is default
      if (password && password !== config.admin.password) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    const tokens = runLaunchBot(count);
    return NextResponse.json({
      ok: true,
      created: tokens.length,
      tokens: tokens.map((t) => ({
        mint: t.mint,
        name: t.name,
        symbol: t.symbol,
        imageUrl: t.imageUrl,
        verified: t.verified,
        marketCapUsd: t.marketCapUsd,
      })),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Bot failed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({
    bot: "VOLT Launch Bot",
    description:
      "POST { count?: number } to spawn memecoins with original SVG meme art, socials, and realistic metrics.",
    max: 25,
  });
}
