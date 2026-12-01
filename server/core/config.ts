import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { systemSettings } from "../db/schema";
import type { AppDatabase } from "../db/client";

export interface AppConfig {
  port: number;
  s3Port: number;
  s3PublicUrl: string;
  panelPublicUrl: string;
  host: string;
  dataDir: string;
  adminEmail: string;
  adminPassword: string;
  encryptionKey: string;
  googleClientId: string;
  googleClientSecret: string;
  googleRedirectUri: string;
  isDev: boolean;
}

export function loadConfig(): AppConfig {
  const fileEnv: Record<string, string> = {};
  if (existsSync(".env")) {
    const lines = readFileSync(".env", "utf-8").split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx > 0) {
        const key = trimmed.slice(0, idx).trim();
        let val = trimmed.slice(idx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        fileEnv[key] = val;
      }
    }
  }

  const getEnv = (k: string, fallback: string = "") => process.env[k] || fileEnv[k] || fallback;
  const getCompatEnv = (primary: string, legacy: string, fallback: string = "") =>
    getEnv(primary) || getEnv(legacy) || fallback;

  const dataDir = getCompatEnv("GDRIVES3_DATA_DIR", "G3_DATA_DIR", "./gdrives3-data");
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true });
  }

  return {
    port: Number(getCompatEnv("GDRIVES3_PORT", "G3_PORT", getEnv("PORT", "8787"))),
    s3Port: Number(getCompatEnv("GDRIVES3_S3_PORT", "G3_S3_PORT", "9000")),
    s3PublicUrl: getCompatEnv("GDRIVES3_S3_PUBLIC_URL", "G3_S3_PUBLIC_URL", "").replace(/\/+$/, ""),
    panelPublicUrl: getCompatEnv("GDRIVES3_PANEL_PUBLIC_URL", "G3_PANEL_PUBLIC_URL", "").replace(/\/+$/, ""),
    host: getCompatEnv("GDRIVES3_HOST", "G3_HOST", "0.0.0.0"),
    dataDir,
    adminEmail: getCompatEnv("GDRIVES3_ADMIN_EMAIL", "G3_ADMIN_EMAIL", "admin@gdrives3.local"),
    adminPassword: getCompatEnv("GDRIVES3_ADMIN_PASSWORD", "G3_ADMIN_PASSWORD", "change-me-now"),
    encryptionKey: getCompatEnv("GDRIVES3_ENCRYPTION_KEY", "G3_ENCRYPTION_KEY", ""),
    googleClientId: getCompatEnv("GDRIVES3_GOOGLE_CLIENT_ID", "G3_GOOGLE_CLIENT_ID", ""),
    googleClientSecret: getCompatEnv("GDRIVES3_GOOGLE_CLIENT_SECRET", "G3_GOOGLE_CLIENT_SECRET", ""),
    googleRedirectUri: getCompatEnv(
      "GDRIVES3_GOOGLE_REDIRECT_URI",
      "G3_GOOGLE_REDIRECT_URI",
      "http://localhost:8787/api/accounts/callback"
    ),
    isDev:
      process.env.NODE_ENV !== "production" &&
      getCompatEnv("GDRIVES3_DEV", "G3_DEV", "true") !== "false",
  };
}

/**
 * Resolves the public S3 endpoint URL for presigned links and UI snippets.
 * Prefers GDRIVES3_S3_PUBLIC_URL; otherwise derives hostname from the incoming Host header.
 */
export function resolveS3Endpoint(
  request: Request,
  s3PublicUrl?: string,
  s3Port?: number
): string {
  const configured = (
    s3PublicUrl ||
    process.env.GDRIVES3_S3_PUBLIC_URL ||
    process.env.G3_S3_PUBLIC_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  if (configured) return configured;

  const port = s3Port || Number(process.env.GDRIVES3_S3_PORT || process.env.G3_S3_PORT || 9000);
  const rawProtoHeader = (request.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const reqProto = new URL(request.url).protocol.replace(":", "").toLowerCase();
  const proto =
    rawProtoHeader === "https" || rawProtoHeader === "http"
      ? rawProtoHeader
      : reqProto === "https" || reqProto === "http"
        ? reqProto
        : "http";
  const rawHostHeader = (request.headers.get("x-forwarded-host") || request.headers.get("host") || "")
    .split(",")[0]
    .trim();

  let hostname = "localhost";
  if (rawHostHeader) {
    if (rawHostHeader.startsWith("[")) {
      const endIdx = rawHostHeader.indexOf("]");
      hostname = endIdx >= 0 ? rawHostHeader.slice(0, endIdx + 1) : rawHostHeader;
    } else {
      hostname = rawHostHeader.split(":")[0] || "localhost";
    }
  } else {
    const envHost = process.env.GDRIVES3_HOST || process.env.G3_HOST;
    if (envHost && envHost !== "0.0.0.0") {
      hostname = envHost;
    }
  }

  if (hostname === "0.0.0.0") hostname = "localhost";
  const isStandardPort = (proto === "http" && port === 80) || (proto === "https" && port === 443);
  return isStandardPort ? `${proto}://${hostname}` : `${proto}://${hostname}:${port}`;
}

/**
 * Validates and normalizes an explicit public S3 endpoint URL entered by an admin.
 * Returns "" when cleared so callers fall back to env or Host auto-detection.
 */
export function normalizeS3PublicUrl(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Format Public S3 URL tidak valid (contoh: https://s3.domainkamu.com)");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Public S3 URL harus menggunakan protokol http:// atau https://");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Public S3 URL tidak boleh berisi kredensial, query, atau hash");
  }
  if (parsed.pathname && parsed.pathname !== "/") {
    throw new Error("Public S3 URL harus berupa origin saja tanpa path (contoh: https://s3.domainkamu.com)");
  }

  return `${parsed.protocol}//${parsed.host}`;
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

let observedS3Origin = "";

export function getObservedS3Origin(): string {
  return observedS3Origin;
}

export function clearObservedS3Origin(): void {
  observedS3Origin = "";
}

/**
 * Resolves a configured or OAuth-derived public URL for the Admin Web Panel.
 * Falls back to empty string for local-only setups so startup logs show localhost.
 */
export function resolvePanelPublicUrl(panelPublicUrl?: string, googleRedirectUri?: string): string {
  const explicit = (
    panelPublicUrl ||
    process.env.GDRIVES3_PANEL_PUBLIC_URL ||
    process.env.G3_PANEL_PUBLIC_URL ||
    ""
  ).trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // Ignore malformed explicit panel URL and try redirect URI
    }
  }

  const redirect = (
    googleRedirectUri ||
    process.env.GDRIVES3_GOOGLE_REDIRECT_URI ||
    process.env.G3_GOOGLE_REDIRECT_URI ||
    ""
  ).trim();
  if (redirect) {
    try {
      const parsed = new URL(redirect);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        !LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())
      ) {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // Ignore invalid redirect URI
    }
  }

  return "";
}

/**
 * Observes incoming S3 gateway Host/X-Forwarded-Host headers to auto-detect custom domains.
 * When `trustedProxyOnly` is true, requires GDRIVES3_TRUST_PROXY=true and X-Forwarded-Host.
 * Returns the newly observed origin if it changed, otherwise null.
 */
export function recordObservedS3Origin(request: Request, trustedProxyOnly = false): string | null {
  const rawForwardedHost = (request.headers.get("x-forwarded-host") || "").split(",")[0].trim();
  if (trustedProxyOnly) {
    if (process.env.GDRIVES3_TRUST_PROXY !== "true" || !rawForwardedHost) {
      return null;
    }
  }

  let reqUrl: URL;
  try {
    reqUrl = new URL(request.url);
  } catch {
    return null;
  }

  const rawProtoHeader = (request.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const reqProto = reqUrl.protocol.replace(":", "").toLowerCase();
  const proto =
    rawProtoHeader === "https" || rawProtoHeader === "http"
      ? rawProtoHeader
      : reqProto === "https" || reqProto === "http"
        ? reqProto
        : "http";

  const rawHost = rawForwardedHost || (request.headers.get("host") || "").split(",")[0].trim() || reqUrl.host;
  if (!rawHost) return null;

  let parsed: URL;
  try {
    parsed = new URL(`${proto}://${rawHost}`);
  } catch {
    return null;
  }

  if (LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    return null;
  }

  const normalized = `${parsed.protocol}//${parsed.host}`;
  if (normalized === observedS3Origin) {
    return null;
  }

  observedS3Origin = normalized;
  return normalized;
}

export function getEffectiveS3PublicUrl(
  db: AppDatabase,
  envS3PublicUrl?: string
): { url: string; source: "db" | "env" | "observed" | "auto"; dbValue: string; envValue: string } {
  const row = db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, "s3_public_url"))
    .get();
  const dbValue = (row?.value || "").trim().replace(/\/+$/, "");
  const envValue = (
    envS3PublicUrl ||
    process.env.GDRIVES3_S3_PUBLIC_URL ||
    process.env.G3_S3_PUBLIC_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");

  if (dbValue) {
    return { url: dbValue, source: "db", dbValue, envValue };
  }
  if (envValue) {
    return { url: envValue, source: "env", dbValue: "", envValue };
  }
  if (observedS3Origin) {
    return { url: observedS3Origin, source: "observed", dbValue: "", envValue: "" };
  }
  return { url: "", source: "auto", dbValue: "", envValue: "" };
}
