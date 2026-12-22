import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isSetUp } from "@/lib/setup";
import { APP_NAME } from "@/lib/brand";
import { recoverWithCode } from "../actions";
import ForgotForm from "./ForgotForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Forgot passcode · ${APP_NAME}` };

export default async function ForgotPage() {
  if (!(await isSetUp())) redirect("/setup");
  // No "already signed in? go to Today" here: a successful reset signs this phone in (which refreshes the page),
  // and the new recovery code must stay on screen until it has been saved.
  return (
    <main className="login">
      <header className="appbar login-bar">
        <div className="login-head">
          <img src="/icon-192.png" alt="" width={64} height={64} className="logo" />
          <h1 className="appbar-title">Forgot passcode?</h1>
          <p className="appbar-summary">{APP_NAME}</p>
        </div>
      </header>
      <div className="login-body">
        <ForgotForm action={recoverWithCode} />
        <div className="stack">
          <p className="hint">
            <b>The MD or the other EA:</b> ask the lead EA to set a new passcode for you in Manage access.
          </p>
          <p className="hint">
            <b>Lead EA without a recovery code:</b> whoever runs the hosting can sign in with the emergency passcode, if one is
            set (see docs/MAINTENANCE.md).
          </p>
          <p className="hint center">
            <Link href="/login">Back to sign in</Link>
          </p>
        </div>
      </div>
    </main>
  );
}
