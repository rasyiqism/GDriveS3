<template>
  <div class="space-y-0">
    <!-- Teleport primary action into Sticky Top Header -->
    <Teleport to="#header-actions">
      <button
        @click="openAddProviderModal"
        class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 hover:bg-neutral-800 dark:hover:bg-neutral-100 hover:scale-[1.02] active:scale-[0.98] transition-all duration-150 shadow-2xs"
      >
        <AppIcon name="plus" class="w-3.5 h-3.5" />
        <span>Tambah Provider S3</span>
      </button>
    </Teleport>

    <!-- Policy & Sync Control Strip (Swiss Hairline Docked) -->
    <div class="bg-surface border-b border-subtle p-5 sm:px-6 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="font-bold text-sm text-primary">Kebijakan Failover Layer 2</h2>
          <p class="text-xs text-muted mt-0.5">
            Failover &amp; overflow otomatis ke pool S3 eksternal (R2, B2, Storj, Neon Storage, Supabase, MinIO) tanpa memakai disk lokal VPS.
          </p>
        </div>
        <button
          type="button"
          @click="savePolicy"
          :disabled="savingPolicy"
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-subtle bg-canvas hover:bg-surface-raised text-primary hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50"
        >
          <AppIcon name="save" class="w-3.5 h-3.5" />
          <span>{{ savingPolicy ? "Menyimpan..." : "Simpan Kebijakan" }}</span>
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-5 text-xs">
        <label class="inline-flex items-center gap-2 cursor-pointer text-primary font-medium">
          <input
            v-model="layer2Cfg.enabled"
            type="checkbox"
            class="w-4 h-4 rounded border-subtle accent-neutral-900 dark:accent-white"
          />
          <span>Aktifkan Failover Layer 2</span>
        </label>
        <label class="inline-flex items-center gap-2 cursor-pointer text-secondary">
          <input
            v-model="layer2Cfg.autoSyncToDrive"
            type="checkbox"
            class="w-4 h-4 rounded border-subtle accent-neutral-900 dark:accent-white"
          />
          <span>Auto-migrasi ke Google Drive tiap 1 jam</span>
        </label>
        <label class="inline-flex items-center gap-2 cursor-pointer text-secondary">
          <input
            v-model="layer2Cfg.notifyOnFallback"
            type="checkbox"
            class="w-4 h-4 rounded border-subtle accent-neutral-900 dark:accent-white"
          />
          <span>Kirim alert webhook saat failover</span>
        </label>
      </div>

      <div class="pt-3 border-t border-subtle flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span class="text-secondary">
          Tersimpan di Layer 2 S3: <strong class="text-primary">{{ layer2Stats.objectsCount }}</strong> objek ({{ formatBytes(layer2Stats.totalBytes) }})
        </span>
        <button
          v-if="layer2Stats.objectsCount > 0"
          type="button"
          @click="syncLayer2ToDrive"
          :disabled="syncingLayer2"
          class="px-3 py-1.5 rounded-lg bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 font-semibold text-xs hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50"
        >
          {{ syncingLayer2 ? "Memigrasikan..." : "Migrasikan ke Drive" }}
        </button>
      </div>
    </div>

    <!-- Providers Pool List (Swiss Hairline Docked) -->
    <div class="bg-surface border-b border-subtle divide-y divide-subtle">
      <div
        v-for="p in providers"
        :key="p.id"
        class="p-5 sm:px-6 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-surface-raised/20 transition-colors"
      >
        <div class="flex-1 min-w-0 space-y-2.5">
          <!-- Row 1: Name, Priority, Status -->
          <div class="flex items-center justify-between flex-wrap gap-2">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-7 h-7 rounded-lg bg-canvas border border-subtle flex items-center justify-center font-mono text-xs font-bold text-primary shrink-0">
                S3
              </div>
              <div class="font-mono text-sm font-bold text-primary truncate">{{ p.name }}</div>
              <span class="px-2 py-0.5 rounded-md text-[10px] font-mono bg-canvas border border-subtle text-secondary">
                Prioritas #{{ p.priority }}
              </span>
            </div>

            <span
              class="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-mono rounded-full font-medium border"
              :class="p.status === 'active' ? 'bg-success-bg text-success border-success-border' : 'bg-warning-bg text-warning border-warning-border'"
            >
              <span
                class="w-1.5 h-1.5 rounded-full"
                :class="p.status === 'active' ? 'bg-success' : 'bg-warning'"
              ></span>
              <span>{{ p.status === 'active' ? 'Aktif' : 'Nonaktif' }}</span>
            </span>
          </div>

          <!-- Quota Hairline Progress Bar -->
          <div class="space-y-1">
            <div class="w-full h-1.5 bg-canvas rounded-full overflow-hidden border border-subtle">
              <div
                class="h-full transition-all duration-500"
                :class="getBarColor(p.storageUsage, p.storageLimit)"
                :style="{ width: `${getPercent(p.storageUsage, p.storageLimit)}%` }"
              ></div>
            </div>
          </div>

          <!-- Row 2: Endpoint & Usage Metadata -->
          <div class="text-[11px] font-mono text-muted flex items-center flex-wrap gap-2">
            <span class="truncate max-w-xs">{{ p.endpoint }}</span>
            <span>&bull;</span>
            <span>Bucket: <strong class="text-secondary font-medium">{{ p.bucket }}</strong> ({{ p.region }})</span>
            <span>&bull;</span>
            <span>
              Terpakai: <strong class="text-secondary font-medium">{{ formatBytes(p.storageUsage || 0) }}</strong>
              <template v-if="p.storageLimit > 0"> / {{ formatBytes(p.storageLimit) }} ({{ getPercent(p.storageUsage, p.storageLimit) }}%)</template>
              <template v-else> (Tak terbatas)</template>
            </span>
          </div>

          <div v-if="p.lastError" class="text-[11px] font-mono text-danger truncate">
            Error terakhir: {{ p.lastError }}
          </div>
        </div>

        <!-- Row Actions -->
        <div class="flex items-center justify-end gap-2 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-subtle">
          <button
            @click="testProvider(p.id)"
            :disabled="testingId === p.id"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-subtle text-secondary hover:text-primary hover:bg-surface-raised rounded-lg hover:scale-[1.01] active:scale-[0.98] transition-all disabled:opacity-50"
          >
            <AppIcon name="refresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': testingId === p.id }" />
            <span>{{ testingId === p.id ? "Menguji..." : "Uji Koneksi" }}</span>
          </button>
          <button
            @click="toggleProvider(p)"
            class="px-3 py-1.5 text-xs font-medium border border-subtle text-secondary hover:text-primary hover:bg-surface-raised rounded-lg hover:scale-[1.01] active:scale-[0.98] transition-all"
          >
            {{ p.status === "active" ? "Matikan" : "Aktifkan" }}
          </button>
          <button
            @click="deleteProvider(p.id, p.name)"
            class="px-3 py-1.5 text-xs font-medium border border-danger-border text-danger hover:bg-danger-bg rounded-lg hover:scale-[1.01] active:scale-[0.98] transition-all"
          >
            Hapus
          </button>
        </div>
      </div>

      <!-- Dignified Empty State -->
      <div v-if="providers.length === 0" class="p-16 text-center">
        <div class="max-w-sm mx-auto space-y-3">
          <div class="w-10 h-10 rounded-xl bg-surface-raised border border-subtle flex items-center justify-center mx-auto text-muted">
            <AppIcon name="layers" class="w-5 h-5 opacity-60" />
          </div>
          <div class="text-xs text-secondary font-medium">Belum ada provider S3 Layer 2</div>
          <p class="text-[11px] text-muted">
            Hubungkan layanan S3 gratis seperti Cloudflare R2, Backblaze B2, Storj, Neon Object Storage, Supabase, atau MinIO sebagai cadangan failover otomatis.
          </p>
          <button
            @click="openAddProviderModal"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 hover:bg-neutral-800 dark:hover:bg-neutral-100 shadow-2xs hover:scale-[1.02] active:scale-[0.98] transition-all"
          >
            <AppIcon name="plus" class="w-3.5 h-3.5" />
            <span>Tambah Provider S3</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Modal Tambah Provider S3 Layer 2 -->
    <div
      v-if="showAddModal"
      class="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 max-sm:items-end max-sm:p-0"
    >
      <div class="bg-surface border border-subtle rounded-2xl p-6 max-w-lg w-full shadow-md space-y-4 max-h-[90vh] overflow-y-auto max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:border-b-0 max-sm:p-5">
        <div class="sm:hidden w-10 h-1 rounded-full bg-border-subtle mx-auto -mt-1 mb-2"></div>

        <div class="flex items-center justify-between">
          <h2 class="font-bold text-base text-primary">Tambah Provider S3 Layer 2</h2>
          <button @click="showAddModal = false" class="p-1 rounded-md text-muted hover:text-primary">&times;</button>
        </div>

        <!-- Quick Presets -->
        <div class="space-y-1.5">
          <div class="text-[11px] font-semibold text-secondary">Preset Cepat</div>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="preset in providerPresets"
              :key="preset.label"
              type="button"
              @click="applyPreset(preset)"
              class="px-2.5 py-1 text-[11px] font-mono rounded-lg border border-subtle bg-canvas hover:bg-surface-raised text-secondary hover:text-primary transition-colors"
            >
              {{ preset.label }}
            </button>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div class="space-y-1">
            <label class="font-semibold text-secondary">Nama Provider</label>
            <input v-model="newProvider.name" type="text" placeholder="Cloudflare R2 Free" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="space-y-1">
            <label class="font-semibold text-secondary">Bucket Name</label>
            <input v-model="newProvider.bucket" type="text" placeholder="gdrives3-l2" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="space-y-1 sm:col-span-2">
            <label class="font-semibold text-secondary">S3 Endpoint URL</label>
            <input v-model="newProvider.endpoint" type="url" placeholder="https://<account-id>.r2.cloudflarestorage.com" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="space-y-1">
            <label class="font-semibold text-secondary">Region</label>
            <input v-model="newProvider.region" type="text" placeholder="auto" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="space-y-1">
            <label class="font-semibold text-secondary">Key Prefix</label>
            <input v-model="newProvider.prefix" type="text" placeholder="gdrives3/" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="space-y-1">
            <label class="font-semibold text-secondary">Access Key ID</label>
            <input v-model="newProvider.accessKeyId" type="text" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="space-y-1">
            <label class="font-semibold text-secondary">Secret Access Key</label>
            <input v-model="newProvider.secretAccessKey" type="password" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="space-y-1">
            <label class="font-semibold text-secondary">Batas Kuota (GB, 0 = tak terbatas)</label>
            <input v-model.number="newProvider.limitGb" type="number" min="0" step="1" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="space-y-1">
            <label class="font-semibold text-secondary">Prioritas (1 = utama)</label>
            <input v-model.number="newProvider.priority" type="number" min="1" max="100" class="w-full px-3 py-1.5 bg-canvas border border-subtle rounded-lg font-mono text-primary focus:outline-none focus:border-border-strong" />
          </div>
          <div class="sm:col-span-2">
            <label class="inline-flex items-center gap-2 cursor-pointer text-secondary">
              <input v-model="newProvider.forcePathStyle" type="checkbox" class="w-3.5 h-3.5 accent-neutral-900 dark:accent-white" />
              <span>Gunakan Path-Style URL (<code>endpoint/bucket/key</code>)</span>
            </label>
          </div>
        </div>

        <div class="flex justify-end gap-2 pt-2 border-t border-subtle">
          <button @click="showAddModal = false" class="px-3 py-1.5 text-xs font-medium border border-subtle rounded-lg hover:bg-surface-raised text-secondary">
            Batal
          </button>
          <button
            @click="createProvider"
            :disabled="adding"
            class="px-4 py-1.5 text-xs font-semibold bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 rounded-lg shadow-2xs disabled:opacity-50"
          >
            {{ adding ? "Menyimpan..." : "Simpan Provider" }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from "vue";
import AppIcon from "../components/AppIcon.vue";
import { useToast } from "../composables/useToast";
import { formatBytes } from "../lib/format";

const toast = useToast();
const providers = ref<any[]>([]);
const showAddModal = ref(false);
const adding = ref(false);
const testingId = ref<string | null>(null);
const savingPolicy = ref(false);
const syncingLayer2 = ref(false);

const layer2Cfg = ref({
  enabled: true,
  autoSyncToDrive: true,
  notifyOnFallback: true,
});

const layer2Stats = ref({
  objectsCount: 0,
  totalBytes: 0,
  activeProvidersCount: 0,
});

const providerPresets = [
  { label: "Cloudflare R2 (10GB)", name: "Cloudflare R2", endpoint: "https://<ACCOUNT_ID>.r2.cloudflarestorage.com", region: "auto", limitGb: 10, forcePathStyle: true },
  { label: "Backblaze B2 (10GB)", name: "Backblaze B2", endpoint: "https://s3.us-west-004.backblazeb2.com", region: "us-west-004", limitGb: 10, forcePathStyle: true },
  { label: "Storj DCS (25GB)", name: "Storj S3", endpoint: "https://gateway.storjshare.io", region: "us1", limitGb: 25, forcePathStyle: true },
  { label: "Neon Storage", name: "Neon Object Storage", endpoint: "https://<BRANCH_S3_ENDPOINT>", region: "us-east-2", limitGb: 0, forcePathStyle: true },
  { label: "Supabase S3", name: "Supabase Storage", endpoint: "https://<PROJECT_REF>.supabase.co/storage/v1/s3", region: "ap-southeast-1", limitGb: 1, forcePathStyle: true },
  { label: "MinIO / Custom", name: "MinIO S3", endpoint: "https://s3.example.com", region: "us-east-1", limitGb: 0, forcePathStyle: true },
];

const newProvider = ref({
  name: "",
  endpoint: "",
  region: "auto",
  bucket: "",
  prefix: "gdrives3/",
  accessKeyId: "",
  secretAccessKey: "",
  limitGb: 10,
  priority: 1,
  forcePathStyle: true,
});

function getPercent(usage: number, limit: number) {
  if (!limit || limit === 0) return 0;
  return Math.min(100, Math.round(((usage || 0) / limit) * 100));
}

function getBarColor(usage: number, limit: number) {
  const p = getPercent(usage, limit);
  if (p >= 90) return "bg-rose-500";
  if (p >= 75) return "bg-amber-500";
  return "bg-neutral-900 dark:bg-white";
}

function openAddProviderModal() {
  newProvider.value = {
    name: "",
    endpoint: "",
    region: "auto",
    bucket: "",
    prefix: "gdrives3/",
    accessKeyId: "",
    secretAccessKey: "",
    limitGb: 10,
    priority: providers.value.length + 1,
    forcePathStyle: true,
  };
  showAddModal.value = true;
}

function applyPreset(preset: typeof providerPresets[number]) {
  newProvider.value.name = preset.name;
  newProvider.value.endpoint = preset.endpoint;
  newProvider.value.region = preset.region;
  newProvider.value.limitGb = preset.limitGb;
  newProvider.value.forcePathStyle = preset.forcePathStyle;
}

async function loadAll() {
  try {
    const [pRes, sRes] = await Promise.all([
      fetch("/api/layer2/providers"),
      fetch("/api/layer2/status"),
    ]);
    if (pRes.ok) providers.value = await pRes.json();
    if (sRes.ok) {
      const data = await sRes.json();
      if (data.config) layer2Cfg.value = data.config;
      if (data.stats) layer2Stats.value = data.stats;
    }
  } catch {
    toast.error("Gagal memuat data Layer 2 S3 Pool");
  }
}

async function savePolicy() {
  savingPolicy.value = true;
  try {
    const res = await fetch("/api/settings/layer2", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(layer2Cfg.value),
    });
    if (res.ok) {
      toast.success("Kebijakan Layer 2 berhasil disimpan");
    } else {
      toast.error("Gagal menyimpan kebijakan Layer 2");
    }
  } catch {
    toast.error("Kesalahan jaringan saat menyimpan kebijakan");
  } finally {
    savingPolicy.value = false;
  }
}

async function createProvider() {
  if (adding.value) return;
  adding.value = true;
  try {
    const limitBytes =
      newProvider.value.limitGb > 0
        ? Math.floor(newProvider.value.limitGb * 1024 * 1024 * 1024)
        : 0;
    const res = await fetch("/api/layer2/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newProvider.value.name,
        endpoint: newProvider.value.endpoint,
        region: newProvider.value.region,
        bucket: newProvider.value.bucket,
        prefix: newProvider.value.prefix,
        accessKeyId: newProvider.value.accessKeyId,
        secretAccessKey: newProvider.value.secretAccessKey,
        forcePathStyle: newProvider.value.forcePathStyle,
        storageLimit: limitBytes,
        priority: newProvider.value.priority,
      }),
    });
    if (res.ok) {
      toast.success("Provider S3 Layer 2 ditambahkan");
      showAddModal.value = false;
      await loadAll();
    } else {
      const err = await res.json().catch(() => ({}));
      toast.error(err.error || "Gagal menambahkan provider S3");
    }
  } catch {
    toast.error("Kesalahan jaringan saat menambah provider S3");
  } finally {
    adding.value = false;
  }
}

async function testProvider(id: string) {
  testingId.value = id;
  try {
    const res = await fetch(`/api/layer2/providers/${id}/test`, { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      toast.success(data.message || "Koneksi Layer 2 berhasil!");
    } else {
      const err = await res.json().catch(() => ({}));
      toast.error(err.error || "Uji koneksi S3 Layer 2 gagal");
    }
    await loadAll();
  } catch {
    toast.error("Kesalahan jaringan saat menguji provider S3");
  } finally {
    testingId.value = null;
  }
}

async function toggleProvider(p: any) {
  const nextStatus = p.status === "active" ? "disabled" : "active";
  try {
    const res = await fetch(`/api/layer2/providers/${p.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus }),
    });
    if (res.ok) {
      toast.success(`Provider '${p.name}' ${nextStatus === "active" ? "diaktifkan" : "dinonaktifkan"}`);
      await loadAll();
    } else {
      toast.error("Gagal mengubah status provider");
    }
  } catch {
    toast.error("Kesalahan jaringan");
  }
}

async function deleteProvider(id: string, name: string) {
  if (!confirm(`Hapus provider S3 Layer 2 '${name}'?`)) return;
  try {
    const res = await fetch(`/api/layer2/providers/${id}`, { method: "DELETE" });
    if (res.ok) {
      toast.success("Provider S3 Layer 2 dihapus");
      await loadAll();
    } else {
      const err = await res.json().catch(() => ({}));
      toast.error(err.error || "Gagal menghapus provider S3");
    }
  } catch {
    toast.error("Kesalahan jaringan saat menghapus provider");
  }
}

async function syncLayer2ToDrive() {
  syncingLayer2.value = true;
  try {
    const res = await fetch("/api/layer2/sync", { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      toast.success(`Migrasi selesai: ${data.migrated} berhasil, ${data.failed} gagal, tersisa ${data.remaining}`);
      await loadAll();
    } else {
      toast.error("Gagal memigrasikan objek Layer 2 ke Drive");
    }
  } catch {
    toast.error("Kesalahan jaringan saat migrasi Layer 2");
  } finally {
    syncingLayer2.value = false;
  }
}

onMounted(() => {
  loadAll();
});
</script>
