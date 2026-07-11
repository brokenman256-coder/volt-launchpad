"use client";

import { useEffect, useState } from "react";
import { VoltLogo } from "../layout/VoltLogo";

export function WelcomeModal() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const seen = localStorage.getItem("volt_welcome");
    if (!seen) setOpen(true);
  }, []);

  function dismiss() {
    localStorage.setItem("volt_welcome", "1");
    setOpen(false);
  }

  if (!open) return null;

  return (
    <div className="welcome-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm">
      <div className="welcome-panel w-full max-w-md overflow-hidden rounded-3xl border border-white/10 bg-[#0c0c14] shadow-2xl">
        <div className="relative flex h-44 items-end justify-center overflow-hidden bg-gradient-to-b from-violet-900/80 via-[#12122a] to-[#0c0c14]">
          <div className="absolute -left-6 top-8 h-24 w-24 rounded-full bg-violet-400/30 blur-2xl" />
          <div className="absolute right-0 top-4 h-32 w-32 rounded-full bg-cyan-400/20 blur-3xl" />
          <div className="relative mb-4 anim-float text-5xl">⚡</div>
        </div>
        <div className="px-6 pb-6 pt-2 text-center">
          <div className="mb-3 flex justify-center">
            <VoltLogo size="lg" />
          </div>
          <p className="text-[15px] font-semibold text-white">
            Welcome to VOLT
          </p>
          <p className="mt-2 text-sm leading-relaxed text-[#999]">
            Fair bonding-curve launches on Solana. Anyone can create. Everyone
            can trade. Graduates seed open-market liquidity. Prices move fast —
            trade carefully.
          </p>
          <button onClick={dismiss} className="volt-btn mt-5 w-full py-3 text-sm">
            Enter launchpad
          </button>
          <p className="mt-4 text-[10px] leading-relaxed text-[#555]">
            By continuing you confirm you are 18+, accept the risks of digital
            assets, and agree to platform terms. Not financial advice.
          </p>
        </div>
      </div>
    </div>
  );
}
