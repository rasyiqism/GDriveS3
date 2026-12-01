import { describe, it, expect, beforeAll, afterAll, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { eq } from "drizzle-orm";
import { initDatabase } from "../server/db/client";
import { buckets, systemSettings } from "../server/db/schema";
import { TokenCipher } from "../server/core/crypto";
import { GoogleOAuth } from "../server/drive/oauth";
import { Balancer } from "../server/drive/balancer";
import { S3Engine } from "../server/s3/engine";
import { createApiRouter } from "../server/api/routes";
import { clearLoginRateLimits } from "../server/api/auth";
import {
  clearObservedS3Origin,
  getEffectiveS3PublicUrl,
  normalizeS3PublicUrl,
  recordObservedS3Origin,
  resolvePanelPublicUrl,
} from "../server/core/config";

describe("Public S3 Endpoint Config & Override", () => {
  let tempDir: string;
  let db: ReturnType<typeof initDatabase>["db"];
  let api: ReturnType<typeof createApiRouter>;
  let sessionCookie = "";
  let bucketId = "";

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "gdrives3-endpoint-test-"));
    const initialized = initDatabase(tempDir, "admin@test.local", "secret-admin-pass");
    db = initialized.db;
    const key = Buffer.from(new Uint8Array(32).fill(9)).toString("base64");
    const cipher = await TokenCipher.init(key, tempDir);
    const oauth = new GoogleOAuth("", "", "");
    const balancer = new Balancer(db, oauth, cipher);
    const engine = new S3Engine(db, balancer, oauth, cipher, tempDir);

    api = createApiRouter(db, oauth, cipher, engine, {
      s3PublicUrl: "https://env-s3.example.com",
      s3Port: 9000,
    });

    bucketId = crypto.randomUUID();
    db.insert(buckets)
      .values({
        id: bucketId,
        name: "media-bucket",
        createdAt: new Date().toISOString(),
      })
      .run();

    const loginRes = await api.handle(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@test.local", password: "secret-admin-pass" }),
      })
    );
    const setCookie = loginRes.headers.get("set-cookie") || "";
    const match = setCookie.match(/gdrives3_session=([^;]+)/);
    sessionCookie = `gdrives3_session=${match![1]}`;
  });

  afterEach(() => {
    clearObservedS3Origin();
    delete process.env.GDRIVES3_TRUST_PROXY;
  });

  afterAll(() => {
    clearObservedS3Origin();
    clearLoginRateLimits();
    delete process.env.GDRIVES3_TRUST_PROXY;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("normalizes valid origins and rejects invalid URLs", () => {
    expect(normalizeS3PublicUrl(" https://s3.novella.id/ ")).toBe("https://s3.novella.id");
    expect(normalizeS3PublicUrl("http://192.168.1.50:9000/")).toBe("http://192.168.1.50:9000");
    expect(normalizeS3PublicUrl("   ")).toBe("");

    expect(() => normalizeS3PublicUrl("not-a-url")).toThrow();
    expect(() => normalizeS3PublicUrl("ftp://s3.novella.id")).toThrow();
    expect(() => normalizeS3PublicUrl("https://s3.novella.id/custom-path")).toThrow();
    expect(() => normalizeS3PublicUrl("https://user:pass@s3.novella.id")).toThrow();
  });

  it("prioritizes DB override over env var and falls back to auto-detect", () => {
    // Initially DB empty -> uses env
    expect(getEffectiveS3PublicUrl(db, "https://env-s3.example.com")).toEqual({
      url: "https://env-s3.example.com",
      source: "env",
      dbValue: "",
      envValue: "https://env-s3.example.com",
    });

    // Empty env and empty DB -> auto
    expect(getEffectiveS3PublicUrl(db, "")).toEqual({
      url: "",
      source: "auto",
      dbValue: "",
      envValue: "",
    });

    // DB override wins over env
    db.insert(systemSettings)
      .values({ key: "s3_public_url", value: "https://s3.novella.id" })
      .onConflictDoUpdate({ target: systemSettings.key, set: { value: "https://s3.novella.id" } })
      .run();

    expect(getEffectiveS3PublicUrl(db, "https://env-s3.example.com")).toEqual({
      url: "https://s3.novella.id",
      source: "db",
      dbValue: "https://s3.novella.id",
      envValue: "https://env-s3.example.com",
    });

    // Clean up DB setting for API tests below
    db.delete(systemSettings).where(eq(systemSettings.key, "s3_public_url")).run();
  });

  it("updates /api/settings/endpoint, /api/stats, and /api/buckets/:id/presign dynamically", async () => {
    // Initially env-configured
    const initialGet = await api.handle(
      new Request("https://drive.novella.id/api/settings/endpoint", {
        headers: { Cookie: sessionCookie, Host: "drive.novella.id" },
      })
    );
    expect(initialGet.status).toBe(200);
    const initialBody = await initialGet.json();
    expect(initialBody.source).toBe("env");
    expect(initialBody.effectiveEndpoint).toBe("https://env-s3.example.com");

    // Reject invalid URL
    const badPut = await api.handle(
      new Request("https://drive.novella.id/api/settings/endpoint", {
        method: "PUT",
        headers: { Cookie: sessionCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ s3PublicUrl: "https://s3.novella.id/with-path" }),
      })
    );
    expect(badPut.status).toBe(400);

    // Save DB override via API
    const goodPut = await api.handle(
      new Request("https://drive.novella.id/api/settings/endpoint", {
        method: "PUT",
        headers: { Cookie: sessionCookie, Host: "drive.novella.id", "Content-Type": "application/json" },
        body: JSON.stringify({ s3PublicUrl: "https://s3.novella.id/" }),
      })
    );
    expect(goodPut.status).toBe(200);
    const putBody = await goodPut.json();
    expect(putBody.s3PublicUrl).toBe("https://s3.novella.id");
    expect(putBody.effectiveEndpoint).toBe("https://s3.novella.id");
    expect(putBody.source).toBe("db");

    // /api/stats reflects DB override
    const statsRes = await api.handle(
      new Request("https://drive.novella.id/api/stats", {
        headers: { Cookie: sessionCookie, Host: "drive.novella.id" },
      })
    );
    expect(statsRes.status).toBe(200);
    const statsBody = await statsRes.json();
    expect(statsBody.s3Endpoint).toBe("https://s3.novella.id");
    expect(statsBody.s3EndpointConfigured).toBe(true);
    expect(statsBody.s3EndpointSource).toBe("db");

    // /api/buckets/:id/presign signs URL with https://s3.novella.id
    const presignRes = await api.handle(
      new Request(`https://drive.novella.id/api/buckets/${bucketId}/presign`, {
        method: "POST",
        headers: { Cookie: sessionCookie, Host: "drive.novella.id", "Content-Type": "application/json" },
        body: JSON.stringify({ key: "folder/hello.txt", method: "GET", expiresIn: 3600 }),
      })
    );
    expect(presignRes.status).toBe(200);
    const presignBody = await presignRes.json();
    expect(presignBody.url.startsWith("https://s3.novella.id/media-bucket/folder/hello.txt?")).toBe(true);
    expect(presignBody.url).toContain("X-Amz-Signature=");

    // Clear DB override -> reverts cleanly to env
    const clearPut = await api.handle(
      new Request("https://drive.novella.id/api/settings/endpoint", {
        method: "PUT",
        headers: { Cookie: sessionCookie, Host: "drive.novella.id", "Content-Type": "application/json" },
        body: JSON.stringify({ s3PublicUrl: "" }),
      })
    );
    expect(clearPut.status).toBe(200);
    const clearedBody = await clearPut.json();
    expect(clearedBody.source).toBe("env");
    expect(clearedBody.effectiveEndpoint).toBe("https://env-s3.example.com");
  });

  it("auto-detects Web Panel domain from explicit URL or OAuth redirect URI while ignoring localhost", () => {
    expect(resolvePanelPublicUrl("https://panel.custom.dev/", "https://other.custom.dev/api/accounts/callback")).toBe(
      "https://panel.custom.dev"
    );
    expect(resolvePanelPublicUrl("", "https://drive.novella.id/api/accounts/callback")).toBe("https://drive.novella.id");
    expect(resolvePanelPublicUrl("", "http://localhost:8787/api/accounts/callback")).toBe("");
    expect(resolvePanelPublicUrl("", "http://127.0.0.1:8787/api/accounts/callback")).toBe("");
  });

  it("records runtime custom S3 domain safely and enforces db > env > observed > auto priority", () => {
    // When trustedProxyOnly=true without GDRIVES3_TRUST_PROXY=true, ignore spoofed Host/X-Forwarded-Host
    delete process.env.GDRIVES3_TRUST_PROXY;
    const spoofed = recordObservedS3Origin(
      new Request("http://localhost:9000/", {
        headers: { "x-forwarded-host": "evil.example.com", "x-forwarded-proto": "https" },
      }),
      true
    );
    expect(spoofed).toBeNull();
    expect(getEffectiveS3PublicUrl(db, "").source).toBe("auto");

    // Localhost requests are ignored even when trusted
    process.env.GDRIVES3_TRUST_PROXY = "true";
    expect(
      recordObservedS3Origin(
        new Request("http://localhost:9000/", {
          headers: { "x-forwarded-host": "localhost:9000", "x-forwarded-proto": "http" },
        }),
        true
      )
    ).toBeNull();

    // Trusted proxy request on custom domain updates observed origin
    const detected = recordObservedS3Origin(
      new Request("http://127.0.0.1:9000/my-bucket", {
        headers: { "x-forwarded-host": "s3.novella.id", "x-forwarded-proto": "https" },
      }),
      true
    );
    expect(detected).toBe("https://s3.novella.id");

    // Repeated request on same domain returns null (no duplicate log noise)
    expect(
      recordObservedS3Origin(
        new Request("http://127.0.0.1:9000/my-bucket", {
          headers: { "x-forwarded-host": "s3.novella.id", "x-forwarded-proto": "https" },
        }),
        true
      )
    ).toBeNull();

    // Priority: auto < observed < env < db
    expect(getEffectiveS3PublicUrl(db, "")).toEqual({
      url: "https://s3.novella.id",
      source: "observed",
      dbValue: "",
      envValue: "",
    });
    expect(getEffectiveS3PublicUrl(db, "https://env-s3.example.com").source).toBe("env");

    // Authenticated direct Host request without trustedProxyOnly works for any custom domain
    const authedDetected = recordObservedS3Origin(
      new Request("https://s3.tenant-two.org/bucket/key", {
        headers: { host: "s3.tenant-two.org" },
      }),
      false
    );
    expect(authedDetected).toBe("https://s3.tenant-two.org");
    expect(getEffectiveS3PublicUrl(db, "").url).toBe("https://s3.tenant-two.org");
  });
});
