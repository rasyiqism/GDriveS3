<template>
  <div class="space-y-0">
    <!-- Teleport primary action into Sticky Top Header -->
    <Teleport to="#header-actions">
      <div class="flex items-center gap-2">
        <button
          @click="saveAll"
          :disabled="saving"
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 hover:bg-neutral-800 dark:hover:bg-neutral-100 hover:scale-[1.02] active:scale-[0.98] transition-all duration-150 shadow-2xs disabled:opacity-50"
        >
          <AppIcon name="check" class="w-3.5 h-3.5" />
          <span>{{ saving ? "Menyimpan..." : "Simpan" }}</span>
        </button>
      </div>
    </Teleport>

    <!-- 2-Column Docked Swiss Hairline Settings Grid -->
    <div class="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-subtle border-b border-subtle bg-surface">
      <!-- Section 1: Webhook & Alerts -->
      <div class="p-5 sm:p-6 space-y-5">
        <div class="flex items-center justify-between border-b border-subtle pb-3">
          <div>
            <h2 class="font-bold text-sm text-primary">Webhook & Peringatan</h2>
            <p class="text-xs text-muted mt-0.5">Kirim notifikasi ke Discord, Slack, atau endpoint HTTP saat kuota menipis.</p>
          </div>
          <label class="inline-flex items-center gap-2 cursor-pointer text-xs font-mono font-medium">
            <input
              v-model="webhook.enabled"
              type="checkbox"
              class="w-4 h-4 rounded border-subtle accent-neutral-900 dark:accent-white"
            />
            <span class="text-primary">{{ webhook.enabled ? "Aktif" : "Mati" }}</span>
          </label>
        </div>

        <div class="space-y-4">
          <div class="space-y-1.5">
            <label class="text-xs font-semibold text-secondary">Webhook URL</label>
            <input
              v-model="webhook.url"
              type="url"
              placeholder="https://discord.com/api/webhooks/..."
              class="w-full px-3.5 py-2 text-xs bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong focus:ring-2 focus:ring-indigo-500/15 transition-all"
            />
          </div>

          <div class="space-y-1.5">
            <label class="text-xs font-semibold text-secondary">Batas Peringatan Kuota (%)</label>
            <div class="flex items-center gap-3">
              <input
                v-model.number="webhook.thresholdPercent"
                type="number"
                min="10"
                max="99"
                class="w-24 px-3 py-2 text-xs bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong"
              />
              <span class="text-xs text-muted font-mono">Picu alert saat pemakaian akun &ge; {{ webhook.thresholdPercent }}%</span>
            </div>
          </div>

          <div class="space-y-2 pt-1">
            <label class="flex items-center gap-2.5 text-xs text-secondary cursor-pointer">
              <input v-model="webhook.notifyOnQuota" type="checkbox" class="w-4 h-4 rounded border-subtle accent-neutral-900 dark:accent-white" />
              <span>Kirim peringatan saat kuota akun Google Drive melewati batas</span>
            </label>
            <label class="flex items-center gap-2.5 text-xs text-secondary cursor-pointer">
              <input v-model="webhook.notifyOnAuthError" type="checkbox" class="w-4 h-4 rounded border-subtle accent-neutral-900 dark:accent-white" />
              <span>Kirim peringatan saat token OAuth gagal di-refresh</span>
            </label>
          </div>

          <div class="pt-3 border-t border-subtle flex items-center justify-between gap-2">
            <span class="text-[11px] font-mono text-muted">Payload JSON kompatibel Discord &amp; Slack</span>
            <button
              type="button"
              @click="testWebhook"
              :disabled="testing || !webhook.url.trim()"
              class="px-3 py-1.5 text-xs font-medium border border-subtle rounded-lg bg-canvas hover:bg-surface-raised text-primary hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50"
            >
              {{ testing ? "Mengirim..." : "Uji Webhook" }}
            </button>
          </div>
        </div>
      </div>

      <!-- Section 2: Public S3 Endpoint & CORS Policy -->
      <div class="p-5 sm:p-6 space-y-5">
        <div class="border-b border-subtle pb-3">
          <h2 class="font-bold text-sm text-primary">Endpoint Publik &amp; CORS S3 (:{{ s3Port }})</h2>
          <p class="text-xs text-muted mt-0.5">Atur domain publik S3 (reverse proxy) serta origin browser yang diizinkan mengakses endpoint S3.</p>
        </div>

        <div class="space-y-4">
          <div class="p-3.5 rounded-lg bg-canvas border border-subtle space-y-2">
            <div class="flex items-center justify-between gap-2">
              <label class="text-xs font-semibold text-secondary">Public S3 Endpoint URL</label>
              <span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-surface border border-subtle text-muted">
                Sumber: {{ endpointSourceLabel }}
              </span>
            </div>
            <input
              v-model="endpointForm.s3PublicUrl"
              type="url"
              placeholder="https://s3.domainkamu.com"
              class="w-full px-3.5 py-2 text-xs bg-surface border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong focus:ring-2 focus:ring-indigo-500/15 transition-all"
            />
            <p class="text-[11px] text-muted leading-relaxed">
              Untuk deploy di Dokploy, Coolify, Caddy, atau Nginx, isi subdomain S3 tanpa port <code>:9000</code>. Kosongkan untuk memakai env <code>GDRIVES3_S3_PUBLIC_URL</code> atau auto-detect.
              <span class="block font-mono text-secondary mt-1">Aktif: {{ endpointForm.effectiveEndpoint }}</span>
            </p>
          </div>

          <div class="space-y-1.5">
            <label class="text-xs font-semibold text-secondary">Allowed Origins (satu per baris atau <code>*</code>)</label>
            <textarea
              v-model="originsText"
              rows="3"
              placeholder="*&#10;https://app.domainmu.com"
              class="w-full px-3.5 py-2 text-xs bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong focus:ring-2 focus:ring-indigo-500/15 transition-all"
            ></textarea>
          </div>

          <div class="space-y-1.5">
            <label class="text-xs font-semibold text-secondary">Allowed Methods</label>
            <div class="flex flex-wrap gap-2">
              <label
                v-for="m in allMethods"
                :key="m"
                class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-mono cursor-pointer transition-colors"
                :class="cors.allowedMethods.includes(m) ? 'bg-surface-raised border-strong text-primary font-semibold' : 'bg-canvas border-subtle text-muted'"
              >
                <input
                  type="checkbox"
                  :value="m"
                  v-model="cors.allowedMethods"
                  class="hidden"
                />
                <span>{{ m }}</span>
              </label>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="space-y-1.5">
              <label class="text-xs font-semibold text-secondary">Allowed Headers</label>
              <input
                v-model="headersText"
                type="text"
                placeholder="*"
                class="w-full px-3 py-2 text-xs bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong"
              />
            </div>

            <div class="space-y-1.5">
              <label class="text-xs font-semibold text-secondary">Max-Age Preflight (detik)</label>
              <input
                v-model.number="cors.maxAgeSeconds"
                type="number"
                min="0"
                class="w-full px-3 py-2 text-xs bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Second 2-Column Docked Swiss Hairline Grid: Audit & Backup/Transparency -->
    <div class="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-subtle border-b border-subtle bg-surface">
      <!-- Section 3: Audit & Reconcile (Drive <-> SQLite) -->
      <div class="p-5 sm:p-6 space-y-4">
        <div class="flex items-center justify-between border-b border-subtle pb-3 gap-2">
          <div>
            <h2 class="font-bold text-sm text-primary">Audit Sinkronisasi (Drive &harr; SQLite)</h2>
            <p class="text-xs text-muted mt-0.5">Deteksi file yang dihapus manual di Drive atau file orphan yang memakan kuota.</p>
          </div>
          <button
            type="button"
            @click="runAudit"
            :disabled="auditing"
            class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50 shrink-0"
          >
            {{ auditing ? "Memindai..." : "Audit Drive" }}
          </button>
        </div>

        <div v-if="auditResult" class="space-y-3 text-xs font-mono">
          <div class="grid grid-cols-3 gap-2">
            <div class="p-2.5 bg-canvas border border-subtle rounded-lg">
              <div class="text-muted text-[10px] uppercase">File di Drive</div>
              <div class="font-bold text-primary mt-0.5">{{ auditResult.driveFilesCount }}</div>
            </div>
            <div class="p-2.5 bg-canvas border border-subtle rounded-lg">
              <div class="text-muted text-[10px] uppercase">Hilang di Drive</div>
              <div class="font-bold mt-0.5" :class="auditResult.missingInDrive.length ? 'text-danger' : 'text-success'">
                {{ auditResult.missingInDrive.length }}
              </div>
            </div>
            <div class="p-2.5 bg-canvas border border-subtle rounded-lg">
              <div class="text-muted text-[10px] uppercase">Orphan di Drive</div>
              <div class="font-bold mt-0.5" :class="auditResult.orphanInDrive.length ? 'text-warning' : 'text-success'">
                {{ auditResult.orphanInDrive.length }}
              </div>
            </div>
          </div>

          <div v-if="auditResult.accountErrors.length > 0" class="p-2.5 bg-danger-bg border border-danger-border rounded-lg text-danger">
            <div v-for="ae in auditResult.accountErrors" :key="ae.accountId">
              {{ ae.email }}: {{ ae.error }}
            </div>
          </div>

          <div v-if="auditResult.missingInDrive.length > 0" class="p-3 bg-canvas border border-subtle rounded-lg space-y-2">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-danger">Objek ada di DB tapi hilang di Drive ({{ auditResult.missingInDrive.length }})</span>
              <button
                type="button"
                @click="cleanMissingFromDb"
                :disabled="cleaningAudit"
                class="px-2.5 py-1 rounded border border-danger-border text-danger hover:bg-danger-bg text-[11px]"
              >
                Bersihkan DB
              </button>
            </div>
            <div class="max-h-24 overflow-y-auto space-y-1 text-[11px] text-secondary">
              <div v-for="m in auditResult.missingInDrive" :key="m.objectId" class="truncate">
                {{ m.bucketName }}/{{ m.key }} ({{ m.accountEmail }})
              </div>
            </div>
          </div>

          <div v-if="auditResult.orphanInDrive.length > 0" class="p-3 bg-canvas border border-subtle rounded-lg space-y-2">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-warning">File orphan di Drive ({{ auditResult.orphanInDrive.length }})</span>
              <button
                type="button"
                @click="deleteOrphansFromDrive"
                :disabled="cleaningAudit"
                class="px-2.5 py-1 rounded border border-warning-border text-warning hover:bg-warning-bg text-[11px]"
              >
                Hapus dari Drive
              </button>
            </div>
            <div class="max-h-24 overflow-y-auto space-y-1 text-[11px] text-secondary">
              <div v-for="o in auditResult.orphanInDrive" :key="o.driveFileId" class="truncate">
                {{ o.folderName }}/{{ o.name }} ({{ formatBytes(o.size) }})
              </div>
            </div>
          </div>

          <div
            v-if="auditResult.missingInDrive.length === 0 && auditResult.orphanInDrive.length === 0 && auditResult.accountErrors.length === 0"
            class="p-2.5 bg-success-bg border border-success-border rounded-lg text-success"
          >
            Semua metadata SQLite dan file Google Drive sinkron.
          </div>
        </div>

        <!-- Antrean Hapus Tertunda -->
        <div class="pt-3 border-t border-subtle space-y-2">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-secondary">Antrean Hapus Drive Tertunda ({{ pendingDeletes.length }})</span>
            <button
              v-if="pendingDeletes.length > 0"
              type="button"
              @click="retryPendingDeletes"
              :disabled="retryingDeletes"
              class="px-2.5 py-1 text-[11px] font-mono border border-subtle rounded-lg hover:bg-surface-raised text-primary"
            >
              {{ retryingDeletes ? "Memproses..." : "Coba Hapus Ulang" }}
            </button>
          </div>
          <div v-if="pendingDeletes.length === 0" class="text-[11px] font-mono text-muted">
            Tidak ada antrean hapus Drive yang gagal.
          </div>
          <div v-else class="max-h-24 overflow-y-auto bg-canvas border border-subtle rounded-lg p-2 space-y-1 text-[11px] font-mono text-secondary">
            <div v-for="pd in pendingDeletes" :key="pd.id" class="truncate">
              {{ pd.objectKey || pd.driveFileId }} &bull; {{ pd.accountEmail }} ({{ pd.attempts }}x: {{ pd.lastError }})
            </div>
          </div>
        </div>
      </div>

      <!-- Section 4: Backup Metadata & Transparansi Arsitektur -->
      <div class="p-5 sm:p-6 space-y-4">
        <div class="flex items-center justify-between border-b border-subtle pb-3 gap-2">
          <div>
            <h2 class="font-bold text-sm text-primary">Backup Metadata &amp; Batasan Sistem</h2>
            <p class="text-xs text-muted mt-0.5">Unduh snapshot SQLite konsisten dan pahami batasan arsitektur Google Drive.</p>
          </div>
          <a
            href="/api/storage/backup"
            class="px-3 py-1.5 text-xs font-semibold rounded-lg border border-subtle bg-canvas hover:bg-surface-raised text-primary hover:scale-[1.02] active:scale-[0.98] transition-all shrink-0"
          >
            Unduh Snapshot .db
          </a>
        </div>

        <div class="space-y-2.5 text-xs text-secondary leading-relaxed">
          <div class="p-3 bg-canvas border border-subtle rounded-xl space-y-1">
            <div class="font-semibold text-primary">1. Kunci Enkripsi Wajib Disimpan</div>
            <p class="text-[11px] text-muted">
              Snapshot <code>gdrives3.db</code> tidak dapat mendekripsi token OAuth, S3 Access Key, maupun kredensial Layer 2 tanpa <code>GDRIVES3_ENCRYPTION_KEY</code> (atau file <code>.enckey</code>). Simpan keduanya di lokasi terpisah.
            </p>
          </div>
          <div class="p-3 bg-canvas border border-subtle rounded-xl space-y-1">
            <div class="font-semibold text-primary">2. Token OAuth Mode Testing (7 Hari)</div>
            <p class="text-[11px] text-muted">
              Jika OAuth consent screen di Google Cloud masih berstatus <em>Testing</em>, Google mencabut refresh token tiap 7 hari. Ubah ke <em>In Production</em> (atau Internal Workspace) untuk pemakaian jangka panjang.
            </p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import AppIcon from "../components/AppIcon.vue";
import { useToast } from "../composables/useToast";
import { formatBytes } from "../lib/format";

const toast = useToast();
const s3Port = ref<number>(9000);
const saving = ref(false);
const testing = ref(false);
const auditing = ref(false);
const cleaningAudit = ref(false);
const retryingDeletes = ref(false);
const auditResult = ref<any | null>(null);
const pendingDeletes = ref<any[]>([]);

const allMethods = ["GET", "PUT", "POST", "DELETE", "HEAD"];

const webhook = ref({
  enabled: false,
  url: "",
  thresholdPercent: 85,
  notifyOnQuota: true,
  notifyOnAuthError: true,
});

const cors = ref({
  allowedOrigins: ["*"],
  allowedMethods: ["GET", "PUT", "POST", "DELETE", "HEAD"],
  allowedHeaders: ["*"],
  maxAgeSeconds: 3600,
});

const originsText = ref("*");
const headersText = ref("*");

const endpointForm = ref({
  s3PublicUrl: "",
  effectiveEndpoint: "http://localhost:9000",
  source: "auto" as "db" | "env" | "observed" | "auto",
  envDefault: "",
});

const endpointSourceLabel = computed(() => {
  if (endpointForm.value.source === "db") return "Panel UI";
  if (endpointForm.value.source === "env") return "Env";
  if (endpointForm.value.source === "observed") return "Auto (S3 Domain)";
  return "Auto-detect";
});

async function loadSettings() {
  try {
    const [wRes, cRes, pRes, sRes, eRes] = await Promise.all([
      fetch("/api/settings/webhook"),
      fetch("/api/settings/cors"),
      fetch("/api/storage/pending-deletes"),
      fetch("/api/stats"),
      fetch("/api/settings/endpoint"),
    ]);

    if (wRes.ok) {
      webhook.value = await wRes.json();
    }
    if (cRes.ok) {
      const data = await cRes.json();
      cors.value = data;
      originsText.value = (data.allowedOrigins || ["*"]).join("\n");
      headersText.value = (data.allowedHeaders || ["*"]).join(", ");
    }
    if (pRes.ok) {
      pendingDeletes.value = await pRes.json();
    }
    if (sRes.ok) {
      const stats = await sRes.json();
      if (stats?.s3Port) s3Port.value = Number(stats.s3Port);
    }
    if (eRes.ok) {
      const eData = await eRes.json();
      endpointForm.value = {
        s3PublicUrl: eData.s3PublicUrl || "",
        effectiveEndpoint: eData.effectiveEndpoint || "http://localhost:9000",
        source: eData.source || "auto",
        envDefault: eData.envDefault || "",
      };
    }
  } catch {
    toast.error("Gagal memuat pengaturan sistem");
  }
}

async function runAudit() {
  auditing.value = true;
  try {
    const res = await fetch("/api/storage/audit", { method: "POST" });
    if (res.ok) {
      auditResult.value = await res.json();
      toast.success("Audit Google Drive selesai");
    } else {
      toast.error("Gagal menjalankan audit Google Drive");
    }
  } catch {
    toast.error("Kesalahan jaringan saat menjalankan audit");
  } finally {
    auditing.value = false;
  }
}

async function cleanMissingFromDb() {
  if (!auditResult.value?.missingInDrive?.length) return;
  if (!confirm(`Hapus ${auditResult.value.missingInDrive.length} metadata objek yang hilang di Drive dari SQLite?`)) return;
  cleaningAudit.value = true;
  try {
    const res = await fetch("/api/storage/audit/cleanup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        missingObjectIds: auditResult.value.missingInDrive.map((m: any) => m.objectId),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      toast.success(`${data.removedDbObjects} metadata dibersihkan dari SQLite`);
      await runAudit();
    } else {
      toast.error("Gagal membersihkan metadata dari SQLite");
    }
  } catch {
    toast.error("Kesalahan jaringan saat membersihkan metadata");
  } finally {
    cleaningAudit.value = false;
  }
}

async function deleteOrphansFromDrive() {
  if (!auditResult.value?.orphanInDrive?.length) return;
  if (!confirm(`Hapus permanen ${auditResult.value.orphanInDrive.length} file orphan dari Google Drive?`)) return;
  cleaningAudit.value = true;
  try {
    const res = await fetch("/api/storage/audit/cleanup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orphanItems: auditResult.value.orphanInDrive.map((o: any) => ({
          accountId: o.accountId,
          driveFileId: o.driveFileId,
        })),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      toast.success(`${data.deletedDriveFiles} file orphan dihapus dari Google Drive`);
      await runAudit();
    } else {
      toast.error("Gagal menghapus file orphan dari Google Drive");
    }
  } catch {
    toast.error("Kesalahan jaringan saat menghapus file orphan");
  } finally {
    cleaningAudit.value = false;
  }
}

async function retryPendingDeletes() {
  retryingDeletes.value = true;
  try {
    const res = await fetch("/api/storage/pending-deletes/retry", { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      toast.success(`Berhasil menghapus ${data.succeeded} file, tersisa ${data.remaining}`);
      const pRes = await fetch("/api/storage/pending-deletes");
      if (pRes.ok) pendingDeletes.value = await pRes.json();
    } else {
      toast.error("Gagal memproses ulang antrean hapus Drive");
    }
  } catch {
    toast.error("Kesalahan jaringan saat retry antrean hapus");
  } finally {
    retryingDeletes.value = false;
  }
}

async function saveAll() {
  saving.value = true;
  try {
    const allowedOrigins = originsText.value
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedHeaders = headersText.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const wRes = await fetch("/api/settings/webhook", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(webhook.value),
    });
    if (!wRes.ok) {
      const err = await wRes.json().catch(() => ({}));
      toast.error(err.error || "Gagal menyimpan webhook");
      return;
    }

    const cRes = await fetch("/api/settings/cors", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...cors.value,
        allowedOrigins: allowedOrigins.length ? allowedOrigins : ["*"],
        allowedHeaders: allowedHeaders.length ? allowedHeaders : ["*"],
      }),
    });
    if (!cRes.ok) {
      const err = await cRes.json().catch(() => ({}));
      toast.error(err.error || "Gagal menyimpan CORS");
      return;
    }

    const eRes = await fetch("/api/settings/endpoint", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ s3PublicUrl: endpointForm.value.s3PublicUrl }),
    });
    if (!eRes.ok) {
      const err = await eRes.json().catch(() => ({}));
      toast.error(err.error || "Gagal menyimpan Public S3 Endpoint");
      return;
    }
    const eData = await eRes.json();
    endpointForm.value = {
      s3PublicUrl: eData.s3PublicUrl || "",
      effectiveEndpoint: eData.effectiveEndpoint || "http://localhost:9000",
      source: eData.source || "auto",
      envDefault: eData.envDefault || "",
    };

    toast.success("Pengaturan Webhook, Endpoint S3 & CORS disimpan");
  } catch {
    toast.error("Kesalahan jaringan saat menyimpan pengaturan");
  } finally {
    saving.value = false;
  }
}

async function testWebhook() {
  testing.value = true;
  try {
    const res = await fetch("/api/settings/webhook/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: webhook.value.url }),
    });
    if (res.ok) {
      toast.success("Notifikasi uji berhasil dikirim!");
    } else {
      const err = await res.json().catch(() => ({}));
      toast.error(err.error || "Gagal mengirim uji webhook");
    }
  } catch {
    toast.error("Kesalahan jaringan saat menguji webhook");
  } finally {
    testing.value = false;
  }
}

onMounted(() => {
  loadSettings();
});
</script>
