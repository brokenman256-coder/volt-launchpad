import { VoltLogo } from "./VoltLogo";
import Link from "next/link";

export function Footer() {
  return (
    <footer className="mt-16 border-t border-white/[0.06] py-10 pb-24 sm:pb-10">
      <div className="mx-auto grid max-w-7xl gap-8 px-4 sm:grid-cols-3 sm:px-6">
        <div>
          <VoltLogo size="sm" />
          <p className="mt-3 max-w-xs text-xs leading-relaxed text-[#555]">
            VOLT is an independent Solana launch lab. Fair bonding curves,
            verified launches, and open-market graduation — built with original
            design and code.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-4 text-xs text-[#666] sm:col-span-2 sm:grid-cols-3">
          <div className="space-y-2">
            <p className="font-semibold text-[#999]">Product</p>
            <Link href="/" className="block hover:text-violet-300">Launchpad</Link>
            <Link href="/?view=dex" className="block hover:text-violet-300">DEX Screener</Link>
            <Link href="/create" className="block hover:text-violet-300">Create</Link>
            <Link href="/leaderboard" className="block hover:text-violet-300">Leaderboard</Link>
          </div>
          <div className="space-y-2">
            <p className="font-semibold text-[#999]">Account</p>
            <Link href="/profile" className="block hover:text-violet-300">Portfolio</Link>
            <Link href="/notifications" className="block hover:text-violet-300">Alerts</Link>
            <Link href="/admin" className="block hover:text-violet-300">Admin</Link>
          </div>
          <div className="space-y-2">
            <p className="font-semibold text-[#999]">Risk</p>
            <p>Memecoins are volatile. DYOR. Not financial advice.</p>
            <p className="text-[#444]">© 2026 VOLT Protocol</p>
          </div>
        </div>
      </div>
    </footer>
  );
}
