"use client";

import { useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { VoltLogo } from "@/components/layout/VoltLogo";
import type { PlatformConfig } from "@/lib/types";
import { Bot } from "lucide-react";

export function AdminPanel() {
  const [password, setPassword] = useState("");
  const [authed, setAuthed] = useState(false);
  const [stats, setStats] = useState<Record<string, number> | null>(null);
  const [config, setConfig] = useState<Partial<PlatformConfig> | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [botMsg, setBotMsg] = useState("");

  async function login() {
    setError("");
    const res = await fetch("/api/admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password, action: "get_stats" }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Login failed");
      return;
    }
    setAuthed(true);
    setStats(data.stats);
    setConfig(data.config);
  }

  async function saveConfig() {
    if (!config) return;
    setSaving(true);
    const res = await fetch("/api/admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password, action: "update_config", data: config }),
    });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json();
      setError(data.error ?? "Save failed");
    }
  }

  async function spawnBots() {
    setBotMsg("Spawning…");
    const res = await fetch("/api/bots/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 8, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBotMsg(data.error ?? "Bot failed");
      return;
    }
    setBotMsg(`Created ${data.created} memecoins with original art`);
  }

  if (!authed) {
    return (
      <AppShell>
        <div className="mx-auto max-w-sm">
          <div className="mb-6 flex justify-center">
            <VoltLogo size="lg" />
          </div>
          <h2 className="mb-2 text-center text-lg font-bold text-white">
            VOLT Control Plane
          </h2>
          <p className="mb-4 text-center text-sm text-[#666]">
            Platform operations & bot orchestration
          </p>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Admin password"
            className="w-full rounded-xl border border-white/10 bg-[#0d0d14] px-4 py-3 text-white outline-none focus:border-violet-400/50"
          />
          {error && <p className="mt-2 text-sm text-red-400">{error}</p>}
          <button onClick={login} className="volt-btn mt-4 w-full py-3 text-sm">
            Login
          </button>
          <p className="mt-3 text-center text-[11px] text-[#555]">
            Default demo password: changeme
          </p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <h2 className="mb-6 text-xl font-bold text-white">VOLT Admin</h2>

      {stats && (
        <div className="mb-6 grid grid-cols-3 gap-3">
          {[
            { label: "Total coins", value: stats.totalTokens },
            { label: "Graduated", value: stats.graduated },
            { label: "Volume (SOL)", value: stats.totalVolume?.toFixed?.(2) ?? stats.totalVolume },
          ].map((s) => (
            <div
              key={s.label}
              className="glass rounded-2xl p-4 text-center"
            >
              <p className="text-[10px] uppercase text-[#555]">{s.label}</p>
              <p className="mt-1 text-lg font-bold text-violet-300">{s.value}</p>
            </div>
          ))}
        </div>
      )}

      <div className="glass mb-6 rounded-2xl p-5">
        <div className="mb-3 flex items-center gap-2 font-semibold">
          <Bot size={16} className="text-cyan-300" />
          Memecoin launch bots
        </div>
        <p className="mb-3 text-sm text-[#888]">
          Spawn legitimate-looking culture coins with original frog/doge/cat/rocket
          SVG art, socials, and curve metrics.
        </p>
        <button onClick={spawnBots} className="volt-btn px-4 py-2 text-sm">
          Spawn 8 bot launches
        </button>
        {botMsg && <p className="mt-2 text-sm text-cyan-300">{botMsg}</p>}
      </div>

      {config && (
        <div className="glass space-y-3 rounded-2xl p-5">
          <p className="font-semibold">Fees</p>
          <label className="block text-xs text-[#666]">
            Creation fee (SOL)
            <input
              type="number"
              step="0.001"
              value={config.fees?.creationFeeSol ?? 0}
              onChange={(e) =>
                setConfig({
                  ...config,
                  fees: {
                    ...config.fees!,
                    creationFeeSol: parseFloat(e.target.value) || 0,
                  },
                })
              }
              className="mt-1 w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
            />
          </label>
          <button
            onClick={saveConfig}
            disabled={saving}
            className="volt-btn px-4 py-2 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save config"}
          </button>
          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>
      )}
    </AppShell>
  );
}
