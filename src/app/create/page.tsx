import { AppShell } from "@/components/layout/AppShell";
import { CreateCoinForm } from "@/components/create/CreateCoinForm";
import { getConfig } from "@/lib/store";

export default function CreatePage() {
  const config = getConfig();

  return (
    <AppShell>
      <div className="mx-auto max-w-lg">
        <h1 className="mb-1 text-center text-2xl font-bold text-white">
          Launch on VOLT
        </h1>
        <p className="mb-8 text-center text-sm text-[#666]">
          Name, ticker, art, and socials — locked after deployment. Add socials
          for a verified badge.
        </p>
        <div className="glass rounded-3xl p-5 sm:p-6">
          <CreateCoinForm creationFeeSol={config.fees.creationFeeSol} />
        </div>
      </div>
    </AppShell>
  );
}
