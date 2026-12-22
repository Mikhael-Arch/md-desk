import "server-only";
import { db } from "./db";
import { APP_NAME, MD_ADDRESS, ORG_NAME } from "./brand";

// The organisation's name and how the app addresses the MD, as chosen on the setup screen (app_settings
// "org_name" and "md_address"). Older sites that never ran setup keep using NEXT_PUBLIC_ORG_NAME and
// NEXT_PUBLIC_MD_ADDRESS (lib/brand.ts). Kept in memory for a minute: they hardly ever change.

export type Brand = { appName: string; orgName: string | null; mdAddress: string; calendarTitle: string };

const TTL_MS = 60_000;
let memo: { at: number; brand: Brand } | null = null;

export function forgetBrand() {
  memo = null;
}

export function makeBrand(orgName: string | null, mdAddress: string | null): Brand {
  const org = orgName?.replace(/\s+/g, " ").trim().slice(0, 60) || ORG_NAME;
  const address = mdAddress?.replace(/\s+/g, " ").trim().slice(0, 40) || MD_ADDRESS;
  return { appName: APP_NAME, orgName: org, mdAddress: address, calendarTitle: org ? `${org} · ${APP_NAME}` : APP_NAME };
}

export async function getBrand(): Promise<Brand> {
  if (memo && Date.now() - memo.at < TTL_MS) return memo.brand;
  const { data, error } = await db().from("app_settings").select("key, value").in("key", ["org_name", "md_address"]);
  const get = (k: string) => ((data ?? []) as { key: string; value: string | null }[]).find((r) => r.key === k)?.value ?? null;
  const brand = makeBrand(error ? null : get("org_name"), error ? null : get("md_address"));
  if (!error) memo = { at: Date.now(), brand };
  return brand;
}
