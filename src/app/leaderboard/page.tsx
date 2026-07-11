"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { TokenImage } from "@/components/ui/TokenImage";
import type { Token } from "@/lib/types";
import Link from "next/link";
import { BadgeCheck, Trophy } from "lucide-react";

function formatUsd(n: number) {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

export default function LeaderboardPage() {
  const [tab, setTab] = useState<"mcap" | "volume" | "gainers" | "holders">(
    "mcap",
  );
  const [tokens, setTokens] = useState<Token[]>([]);

  useEffect(() => {
    const sort =
      tab === "mcap"
        ? "market_cap"
        : tab === "volume"
          ? "volume"
          : tab === "gainers"
            ? "gainers"
            : "holders";
    fetch(`/api/tokens?sort=${sort}`)
      .then((r) => r.json())
      .then((d) => setTokens((d.tokens ?? []).slice(0, 50)));
  }, [tab]);

  const tabs = [
    { id: "mcap" as const, label: "Market cap" },
    { id: "volume" as const, label: "Volume" },
    { id: "gainers" as const, label: "Gainers" },
    { id: "holders" as const, label: "Holders" },
  ];

  return (
    <AppShell>
      <div className="mb-6 flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/30 to-cyan-500/20">
          <Trophy className="text-violet-300" size={20} />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-white">Leaderboards</h1>
          <p className="text-sm text-[#666]">
            Ranked by momentum, capital, and community
          </p>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`rounded-full px-4 py-1.5 text-sm font-semibold transition ${
              tab === t.id
                ? "bg-white text-black"
                : "bg-white/[0.04] text-[#888] hover:text-white"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#0a0a12]/80">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-white/5 text-[10px] uppercase tracking-wider text-[#555]">
              <th className="px-4 py-3">#</th>
              <th className="px-2 py-3">Token</th>
              <th className="px-3 py-3">MCap</th>
              <th className="hidden px-3 py-3 sm:table-cell">Volume</th>
              <th className="px-3 py-3">24h</th>
              <th className="hidden px-3 py-3 md:table-cell">Holders</th>
            </tr>
          </thead>
          <tbody>
            {tokens.map((t, i) => (
              <tr
                key={t.mint}
                className="border-b border-white/[0.03] transition hover:bg-white/[0.03]"
              >
                <td className="px-4 py-3 tabular-nums text-[#555]">
                  {i < 3 ? ["🥇", "🥈", "🥉"][i] : i + 1}
                </td>
                <td className="px-2 py-3">
                  <Link href={`/coin/${t.mint}`} className="flex items-center gap-3">
                    <TokenImage
                      src={t.imageUrl}
                      symbol={t.symbol}
                      name={t.name}
                      size={36}
                      rounded="rounded-lg"
                    />
                    <span className="font-semibold text-white">
                      ${t.symbol}
                      {t.verified && (
                        <BadgeCheck size={13} className="ml-1 inline text-sky-400" />
                      )}
                    </span>
                  </Link>
                </td>
                <td className="px-3 py-3 font-semibold text-violet-300">
                  {formatUsd(t.marketCapUsd)}
                </td>
                <td className="hidden px-3 py-3 text-[#aaa] sm:table-cell">
                  {t.volume24h.toFixed(1)} SOL
                </td>
                <td
                  className={`px-3 py-3 font-semibold ${
                    (t.change24h ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {(t.change24h ?? 0) >= 0 ? "+" : ""}
                  {(t.change24h ?? 0).toFixed(1)}%
                </td>
                <td className="hidden px-3 py-3 text-[#aaa] md:table-cell">
                  {(t.holders ?? 0).toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AppShell>
  );
}
