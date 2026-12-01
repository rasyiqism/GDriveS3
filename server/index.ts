import { Elysia } from "elysia";
import { cors } from "@elysiajs/cors";
import {
  loadConfig,
  getEffectiveS3PublicUrl,
  resolvePanelPublicUrl,
  recordObservedS3Origin,
} from "./core/config";
import { TokenCipher } from "./core/crypto";
import { logger, createHttpLogger } from "./core/logger";
import { getS3CorsConfig } from "./core/corsConfig";
import { getLayer2Config } from "./core/layer2Config";
import { initDatabase } from "./db/client";
import * as schema from "./db/schema";
import { GoogleOAuth } from "./drive/oauth";
import { Balancer } from "./drive/balancer";
import { S3Engine } from "./s3/engine";
import { createS3Router } from "./s3/routes";
import { createApiRouter } from "./api/routes";
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { eq } from "drizzle-orm";

async function main() {
  const config = loadConfig();

  // 1. Inisialisasi DB SQLite & Admin
  const { db, sqlite } = initDatabase(config.dataDir, config.adminEmail, config.adminPassword);

  // 2. Cipher AES-GCM
  const cipher = await TokenCipher.init(config.encryptionKey, config.dataDir);

  // 3. Google OAuth & Balancer
  const oauth = new GoogleOAuth(
    config.googleClientId,
    config.googleClientSecret,
    config.googleRedirectUri
  );

  const balancer = new Balancer(db, oauth, cipher);
  const s3Engine = new S3Engine(db, balancer, oauth, cipher, config.dataDir);

  // Ambil metadata storage pool & strategi penyeimbang untuk banner
  const activeAccounts = db
    .select({ email: schema.driveAccounts.email })
    .from(schema.driveAccounts)
    .where(eq(schema.driveAccounts.status, "connected"))
    .all();
  const accountsCount = activeAccounts.length;
  const primaryEmail = activeAccounts[0]?.email;

  const strategySetting = db
    .select()
    .from(schema.systemSettings)
    .where(eq(schema.systemSettings.key, "balancing_strategy"))
    .get();
  const strategyRaw = strategySetting?.value || "round_robin";
  const strategyLabels: Record<string, string> = {
    round_robin: "Round Robin",
    least_used: "Least Used",
    fill_first: "Fill First",
    hash: "Hash Key",
  };
  const balancingStrategy = strategyLabels[strategyRaw] || strategyRaw;

  // 4. Server 1: S3 API Listener (Port 9000) with Dynamic CORS Policy
  const s3Router = createS3Router(db, s3Engine, cipher);
  const s3App = new Elysia()
    .use(createHttpLogger("s3"))
    .onBeforeHandle(({ request, set }) => {
      const detected = recordObservedS3Origin(request, true);
      if (detected) {
        logger.info("s3", `Terdeteksi custom domain S3 Gateway: ${detected}`);
      }

      const origin = request.headers.get("origin");
      const corsCfg = getS3CorsConfig(db);
      const allowAll = corsCfg.allowedOrigins.includes("*");
      const isAllowed = allowAll || (origin ? corsCfg.allowedOrigins.includes(origin) : false);

      if (isAllowed) {
        set.headers["Access-Control-Allow-Origin"] = allowAll ? "*" : (origin || "*");
        if (!allowAll && origin) {
          set.headers["Vary"] = "Origin";
        }
        set.headers["Access-Control-Allow-Methods"] = corsCfg.allowedMethods.join(", ");
        set.headers["Access-Control-Allow-Headers"] = corsCfg.allowedHeaders.join(", ");
        set.headers["Access-Control-Max-Age"] = String(corsCfg.maxAgeSeconds);
      }

      if (request.method === "OPTIONS") {
        set.status = 204;
        return "";
      }
    })
    .use(s3Router)
    .listen({ port: config.s3Port, hostname: config.host });

  // 5. Server 2: Web Panel & REST API Listener (Port 8787)
  const apiRouter = createApiRouter(db, oauth, cipher, s3Engine, {
    s3PublicUrl: config.s3PublicUrl,
    s3Port: config.s3Port,
    sqlite,
  });
  const panelApp = new Elysia()
    .use(createHttpLogger("api"))
    .use(
      cors({
        origin: config.isDev
          ? ["http://localhost:5173", "http://127.0.0.1:5173", `http://localhost:${config.port}`]
          : false,
      })
    )
    .use(apiRouter);

  // Serve static dist panel jika ada
  const panelDist = resolve(import.meta.dir, "../panel/dist");
  if (existsSync(panelDist)) {
    panelApp.get("*", async ({ params, request, set }) => {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/api" || pathname.startsWith("/api/")) {
        set.status = 404;
        return { error: "Not Found" };
      }
      const subpath = params["*"];
      if (subpath) {
        const targetPath = resolve(panelDist, subpath);
        if (targetPath.startsWith(panelDist + sep)) {
          const file = Bun.file(targetPath);
          if (await file.exists()) {
            return file;
          }
        }
      }
      return Bun.file(join(panelDist, "index.html"));
    });
  }

  panelApp.listen({ port: config.port, hostname: config.host });

  // Cetak banner terminal modern & rapi
  const effectiveS3 = getEffectiveS3PublicUrl(db, config.s3PublicUrl);
  const panelPublicUrl = resolvePanelPublicUrl(config.panelPublicUrl, config.googleRedirectUri);
  logger.printBanner({
    s3Port: config.s3Port,
    panelPort: config.port,
    host: config.host,
    dataDir: config.dataDir,
    oauthConfigured: oauth.isConfigured(),
    accountsCount,
    primaryEmail,
    balancingStrategy,
    s3PublicUrl: effectiveS3.url || undefined,
    panelPublicUrl: panelPublicUrl || undefined,
  });

  // 6. Background Sweeper (membersihkan multipart upload terbengkalai & antrean hapus Drive)
  const sweeper = setInterval(async () => {
    try {
      const swept = await s3Engine.sweepStaleMultipartUploads();
      if (swept > 0) {
        logger.info("sweeper", `Membersihkan ${swept} upload multipart yang kedaluwarsa`);
      }
      const retried = await s3Engine.retryPendingDeletes();
      if (retried.succeeded > 0) {
        logger.info("sweeper", `Menghapus ulang ${retried.succeeded} file tertunda dari Google Drive`);
      }
      const layer2Cfg = getLayer2Config(db);
      if (layer2Cfg.autoSyncToDrive) {
        const synced = await s3Engine.syncLayer2ToDrive();
        if (synced.migrated > 0) {
          logger.info("sweeper", `Memigrasikan ${synced.migrated} objek S3 Layer 2 ke Google Drive`);
        }
      }
    } catch (err) {
      logger.error("sweeper", "Gagal menjalankan pembersihan multipart/Drive", err);
    }
  }, 60 * 60 * 1000);

  // Graceful shutdown
  const shutdown = async () => {
    console.log("");
    logger.info("system", "Mematikan server GDriveS3...");
    clearInterval(sweeper);
    await Promise.allSettled([s3App.stop(), panelApp.stop()]);
    try {
      sqlite.close();
    } catch {
      // Abaikan jika sudah tertutup
    }
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  logger.error("fatal", "Gagal memulai server GDriveS3", err);
  process.exit(1);
});
