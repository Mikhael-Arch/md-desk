import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Banner from "@/components/Banner";
import { APP_NAME } from "@/lib/brand";
import { setupState } from "@/lib/setup";
import SetupFlow from "./SetupFlow";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Set up ${APP_NAME}`, robots: { index: false, follow: false } };

// First-time setup. Once the site has an owner this is a plain 404, the same as any unknown address.
export default async function SetupPage() {
  const state = await setupState();
  if (state === "closed") notFound();
  return (
    <main className="login">
      <header className="appbar login-bar">
        <div className="login-head">
          <img src="/icon-192.png" alt="" width={64} height={64} className="logo" />
          <h1 className="appbar-title">Set up {APP_NAME}</h1>
          <p className="appbar-summary">First-time setup</p>
        </div>
      </header>
      <div className="login-body">
        {state === "no_token" ? (
          <Banner icon="alert" tone="warn" testId="setup-no-token">
            This site isn&apos;t set up yet. Add a SETUP_TOKEN in your hosting settings (see docs/SETUP.md), then redeploy.
          </Banner>
        ) : (
          <SetupFlow appName={APP_NAME} />
        )}
      </div>
    </main>
  );
}
