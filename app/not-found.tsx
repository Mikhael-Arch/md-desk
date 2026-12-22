import Link from "next/link";
import AppHeader from "@/components/AppHeader";
import { APP_NAME } from "@/lib/brand";

export default function NotFound() {
  return (
    <main>
      <AppHeader title="Page not found" summary={APP_NAME} />
      <div className="stack">
        <p>This link doesn&apos;t lead anywhere. It may be old.</p>
        <Link href="/" className="btn wide big">
          Go to {APP_NAME}
        </Link>
      </div>
    </main>
  );
}
