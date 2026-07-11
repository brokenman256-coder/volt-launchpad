"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, Search } from "lucide-react";
import { useState } from "react";
import { VoltLogo } from "./VoltLogo";
import { WalletButton } from "@/components/wallet/WalletButton";

export function Header() {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState("");

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (query.trim()) router.push(`/?q=${encodeURIComponent(query.trim())}`);
    else router.push("/");
  }

  const nav = [
    { href: "/", label: "Launchpad" },
    { href: "/?view=dex", label: "DEX" },
    { href: "/leaderboard", label: "Leaders" },
    { href: "/create", label: "Create" },
    { href: "/profile", label: "Profile" },
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-[#05050a]/80 backdrop-blur-2xl">
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-3 sm:gap-4 sm:px-6">
        <VoltLogo />

        <nav className="ml-1 hidden items-center gap-0.5 lg:flex">
          {nav.map((n) => {
            const active =
              n.href === "/"
                ? pathname === "/"
                : pathname.startsWith(n.href.split("?")[0]) && n.href !== "/";
            return (
              <Link
                key={n.href}
                href={n.href}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-white/10 text-white"
                    : "text-[#777] hover:bg-white/5 hover:text-white"
                }`}
              >
                {n.label}
              </Link>
            );
          })}
        </nav>

        <form onSubmit={handleSearch} className="hidden flex-1 md:block md:max-w-sm lg:max-w-md">
          <div className="relative">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#555]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tokens, tickers, mints…"
              className="w-full rounded-full border border-white/5 bg-white/[0.04] py-2 pl-10 pr-4 text-sm text-white outline-none placeholder:text-[#555] focus:border-violet-400/40 focus:ring-2 focus:ring-violet-500/15"
            />
          </div>
        </form>

        <div className="ml-auto flex items-center gap-2">
          <Link
            href="/notifications"
            className="relative rounded-full border border-white/5 p-2 text-[#888] transition hover:border-white/10 hover:text-white"
            aria-label="Notifications"
          >
            <Bell size={16} />
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-cyan-400" />
          </Link>
          <Link
            href="/create"
            className="volt-btn hidden px-4 py-2 text-sm sm:inline-flex"
          >
            Launch coin
          </Link>
          <WalletButton />
        </div>
      </div>
    </header>
  );
}
