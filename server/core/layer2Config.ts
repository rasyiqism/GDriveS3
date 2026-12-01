import { eq } from "drizzle-orm";
import type { AppDatabase } from "../db/client";
import { systemSettings } from "../db/schema";

export const LAYER2_ACCOUNT_PREFIX = "s3l2:";

export function isLayer2Account(accountId?: string | null): boolean {
  return typeof accountId === "string" && accountId.startsWith(LAYER2_ACCOUNT_PREFIX);
}

export function toLayer2AccountId(providerId: string): string {
  return `${LAYER2_ACCOUNT_PREFIX}${providerId}`;
}

export function extractLayer2ProviderId(accountId: string): string {
  return accountId.startsWith(LAYER2_ACCOUNT_PREFIX)
    ? accountId.slice(LAYER2_ACCOUNT_PREFIX.length)
    : accountId;
}

export interface Layer2Config {
  enabled: boolean;
  autoSyncToDrive: boolean;
  notifyOnFallback: boolean;
}

export const DEFAULT_LAYER2_CONFIG: Layer2Config = {
  enabled: true,
  autoSyncToDrive: true,
  notifyOnFallback: true,
};

export function getLayer2Config(db: AppDatabase): Layer2Config {
  const row = db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, "layer2_config"))
    .get();
  if (!row) return { ...DEFAULT_LAYER2_CONFIG };
  try {
    return { ...DEFAULT_LAYER2_CONFIG, ...JSON.parse(row.value) };
  } catch {
    return { ...DEFAULT_LAYER2_CONFIG };
  }
}

export function saveLayer2Config(db: AppDatabase, cfg: Layer2Config): void {
  const value = JSON.stringify(cfg);
  db.insert(systemSettings)
    .values({ key: "layer2_config", value })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value },
    })
    .run();
}
