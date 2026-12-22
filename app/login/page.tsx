import { redirect } from "next/navigation";
import { getRole } from "@/lib/auth";
import { login } from "./actions";
import LoginForm from "./LoginForm";
import OfflineNote from "./OfflineNote";
import Banner from "@/components/Banner";
import { APP_NAME } from "@/lib/brand";
import { getBrand } from "@/lib/brand-server";
import { isSetUp } from "@/lib/setup";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; locked?: string; revoked?: string }>;
}) {
  if (!(await isSetUp())) redirect("/setup");
  const role = await getRole();
  if (role) redirect(role === "boss" ? "/boss" : "/ea");
  const ORG_NAME = (await getBrand()).orgName;
  const { error, locked, revoked } = await searchParams;
  const left = Number(error);
  return (
    <main className="login">
      <header className="appbar login-bar">
        <div className="login-head">
          <img src="/icon-192.png" alt="" width={64} height={64} className="logo" />
          <h1 className="appbar-title">{APP_NAME}</h1>
          <p className="appbar-summary">{ORG_NAME ?? "Daily plan, decisions and follow-ups"}</p>
        </div>
      </header>
      <div className="login-body">
        {locked && (
          <Banner icon="alert" tone="warn">
            Too many wrong passcodes. Please wait {locked} minute{locked === "1" ? "" : "s"} and try again.
          </Banner>
        )}
        {error && !locked && (
          <Banner icon="alert" tone="warn">
            That passcode didn&apos;t work.
            {left > 0 && left <= 2 && ` ${left} more tr${left === 1 ? "y" : "ies"} before sign-in pauses for 15 minutes.`}
          </Banner>
        )}
        <OfflineNote revoked={revoked === "1"} />
        <LoginForm action={login} />
        <p className="hint center">
          <Link href="/login/forgot">Forgot passcode?</Link>
        </p>
      </div>
    </main>
  );
}
