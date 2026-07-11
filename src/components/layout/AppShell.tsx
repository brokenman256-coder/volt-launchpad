"use client";

import { ReactNode } from "react";
import { Header } from "./Header";
import { Footer } from "./Footer";
import { MobileNav } from "./MobileNav";
import { WelcomeModal } from "../ui/WelcomeModal";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="volt-app min-h-screen bg-[#05050a] text-white">
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-32 top-0 h-96 w-96 rounded-full bg-violet-600/10 blur-3xl" />
        <div className="absolute -right-20 top-40 h-80 w-80 rounded-full bg-cyan-500/10 blur-3xl" />
        <div className="absolute bottom-0 left-1/3 h-72 w-72 rounded-full bg-fuchsia-600/5 blur-3xl" />
      </div>
      <Header />
      <main className="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6">{children}</main>
      <Footer />
      <MobileNav />
      <WelcomeModal />
    </div>
  );
}
