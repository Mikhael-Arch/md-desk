"use client";
import { unsentCount, wipeForSignOut } from "@/lib/offline/runtime";
import Icon from "./Icon";

/**
 * Sign out of this phone. Deletes everything MD Desk saved on it (screens and unsent changes), after a warning
 * if some changes haven't been sent yet. Needs a connection, so the sign-in really ends on the server too.
 */
export default function SignOut({ label = "Sign out" }: { label?: string }) {
  return (
    <form
      action="/logout"
      method="post"
      className="signout"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        if (navigator.onLine === false) {
          window.alert("Signing out needs an internet connection, so this phone is really signed out. Please try again when you're online.");
          return;
        }
        const n = unsentCount();
        if (n > 0 && !window.confirm(`${n} change${n === 1 ? "" : "s"} ${n === 1 ? "hasn't" : "haven't"} been sent. Sign out anyway?`)) return;
        await wipeForSignOut();
        form.submit();
      }}
    >
      <button type="submit" className="btn quiet">
        <Icon name="logout" size="sm" />
        {label}
      </button>
    </form>
  );
}
