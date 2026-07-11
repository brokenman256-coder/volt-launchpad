"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, PlusCircle, Trophy, Wallet } from "lucide-react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";

export function MobileNav() {
  const path = usePathname();
  const { connected, publicKey } = useWallet();
  const { setVisible } = useWalletModal();

  const short = publicKey
    ? `${publicKey.toBase58().slice(0, 4)}…`
    : "Wallet";

  const active = "text-violet-300";
  const idle = "text-[#666]";

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 flex border-t border-white/[0.06] bg-[#05050a]/95 backdrop-blur-xl sm:hidden">
      <Link
        href="/"
        className={`flex flex-1 flex-col items-center gap-0.5 py-2.5 text-[11px] font-medium ${
          path === "/" ? active : idle
        }`}
      >
        <Home size={20} strokeWidth={path === "/" ? 2.4 : 2} />
        Home
      </Link>
      <Link
        href="/leaderboard"
        className={`flex flex-1 flex-col items-center gap-0.5 py-2.5 text-[11px] font-medium ${
          path.startsWith("/leaderboard") ? active : idle
        }`}
      >
        <Trophy size={20} />
        Leaders
      </Link>
      <Link
        href="/create"
        className={`flex flex-1 flex-col items-center gap-0.5 py-2.5 text-[11px] font-medium ${
          path === "/create" ? active : idle
        }`}
      >
        <PlusCircle size={20} strokeWidth={path === "/create" ? 2.4 : 2} />
        Create
      </Link>
      <button
        type="button"
        onClick={() => setVisible(true)}
        className={`flex flex-1 flex-col items-center gap-0.5 py-2.5 text-[11px] font-medium ${
          connected ? active : idle
        }`}
      >
        <Wallet size={20} strokeWidth={connected ? 2.4 : 2} />
        {connected ? short : "Wallet"}
      </button>
    </nav>
  );
}
