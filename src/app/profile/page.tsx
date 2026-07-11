"use client";

import { AppShell } from "@/components/layout/AppShell";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { Copy, Star, Wallet } from "lucide-react";
import { useEffect, useState } from "react";

export default function ProfilePage() {
  const { publicKey, connected } = useWallet();
  const { setVisible } = useWalletModal();
  const [stats, setStats] = useState<{
    tokens: number;
    volume24h: number;
    graduated: number;
  } | null>(null);

  useEffect(() => {
    fetch("/api/stats")
      .then((r) => r.json())
      .then((d) => setStats(d.stats));
  }, []);

  const wallet = publicKey?.toBase58();

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl">
        <h1 className="mb-2 text-2xl font-bold">Portfolio</h1>
        <p className="mb-6 text-sm text-[#666]">
          Holdings, watchlists, reputation, and referral earnings
        </p>

        {!connected || !wallet ? (
          <div className="glass rounded-3xl p-10 text-center">
            <Wallet className="mx-auto mb-3 text-violet-300" size={32} />
            <p className="font-semibold text-white">Connect a wallet</p>
            <p className="mt-1 text-sm text-[#666]">
              Phantom, Solflare & more via adapter
            </p>
            <button
              onClick={() => setVisible(true)}
              className="volt-btn mt-5 px-5 py-2.5 text-sm"
            >
              Connect wallet
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="glass rounded-3xl p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs uppercase tracking-wider text-[#555]">
                    Wallet
                  </p>
                  <p className="mt-1 font-mono text-sm text-white">
                    {wallet.slice(0, 8)}…{wallet.slice(-8)}
                  </p>
                  <p className="mt-2 text-xs text-[#666]">
                    Referral code:{" "}
                    <span className="font-semibold text-violet-300">
                      {wallet.slice(0, 6).toUpperCase()}
                    </span>
                  </p>
                </div>
                <button
                  onClick={() => navigator.clipboard.writeText(wallet)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-3 py-1.5 text-xs text-[#aaa] hover:text-white"
                >
                  <Copy size={12} /> Copy address
                </button>
              </div>
              <div className="mt-6 grid grid-cols-3 gap-3">
                {[
                  { label: "Reputation", value: "100" },
                  { label: "Watchlist", value: "0" },
                  { label: "Trades", value: "—" },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-2xl border border-white/5 bg-black/30 p-3 text-center"
                  >
                    <p className="text-[10px] uppercase text-[#555]">{s.label}</p>
                    <p className="mt-1 text-lg font-bold text-white">{s.value}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="glass rounded-3xl p-6">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <Star size={15} className="text-amber-300" />
                Platform snapshot
              </div>
              {stats ? (
                <div className="grid grid-cols-3 gap-3 text-center text-sm">
                  <div>
                    <p className="text-[#555]">Pairs</p>
                    <p className="font-bold text-white">{stats.tokens}</p>
                  </div>
                  <div>
                    <p className="text-[#555]">24h vol</p>
                    <p className="font-bold text-cyan-300">
                      {stats.volume24h.toFixed(0)} SOL
                    </p>
                  </div>
                  <div>
                    <p className="text-[#555]">Graduated</p>
                    <p className="font-bold text-violet-300">{stats.graduated}</p>
                  </div>
                </div>
              ) : (
                <div className="skeleton-shimmer h-16 rounded-xl" />
              )}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
