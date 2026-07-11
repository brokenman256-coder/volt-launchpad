"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import type { NotificationItem } from "@/lib/types";
import Link from "next/link";
import { Bell } from "lucide-react";

export default function NotificationsPage() {
  const [items, setItems] = useState<NotificationItem[]>([]);

  useEffect(() => {
    fetch("/api/notifications")
      .then((r) => r.json())
      .then((d) => setItems(d.notifications ?? []));
  }, []);

  return (
    <AppShell>
      <div className="mx-auto max-w-2xl">
        <div className="mb-6 flex items-center gap-3">
          <Bell className="text-cyan-300" size={22} />
          <div>
            <h1 className="text-2xl font-bold">Notification center</h1>
            <p className="text-sm text-[#666]">
              Launches, graduations, whale flow, system alerts
            </p>
          </div>
        </div>

        <div className="space-y-2">
          {items.length === 0 ? (
            <div className="glass rounded-2xl py-16 text-center text-[#666]">
              No notifications yet
            </div>
          ) : (
            items.map((n) => (
              <Link
                key={n.id}
                href={n.href || "/"}
                className="glass flex items-start gap-3 rounded-2xl p-4 transition hover:border-violet-400/30"
              >
                <span
                  className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                    n.type === "graduate"
                      ? "bg-amber-400"
                      : n.type === "launch"
                        ? "bg-violet-400"
                        : n.type === "trade"
                          ? "bg-emerald-400"
                          : "bg-cyan-400"
                  }`}
                />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-white">{n.title}</p>
                  <p className="text-sm text-[#888]">{n.body}</p>
                  <p className="mt-1 text-[11px] text-[#555]">
                    {new Date(n.createdAt).toLocaleString()}
                  </p>
                </div>
              </Link>
            ))
          )}
        </div>
      </div>
    </AppShell>
  );
}
