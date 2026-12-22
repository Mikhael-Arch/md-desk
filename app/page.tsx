import { redirect } from "next/navigation";
import { getRole } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function Home() {
  const role = await getRole();
  redirect(role === "boss" ? "/boss" : role ? "/ea" : "/login");
}
