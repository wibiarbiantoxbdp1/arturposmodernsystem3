/* ============================================================================
 * ARTUR POS — F&B, KDS, QR SELF-ORDER, CRM LOYALTY, VOUCHER, OPNAME, ABSENSI
 * File: pos-fnb-addons.js (Version 23.12.2026.3.06)
 * Perbaikan & Fitur Lengkap:
 *  1. Fix Race Condition Status Denah Meja (KOSONG <-> TERISI <-> BOOKED <-> MENUNGGU_BILL)
 *  2. Split Bill, Move Table, Join Table & Void/Waste Item (Jurnal 5205)
 *  3. Editor Modifier Menu, Harga Grosir/UoM & Resep Bahan Baku (BOM) + Auto-Deduct
 *  4. Sinkronisasi Katalog Menu ke Supabase (artur_products) untuk QR Self-Order
 *  5. Buka / Tutup Shift Kasir (Cash Drawer, Kas Masuk/Keluar, Z-Report)
 *  6. Pre-Bill (Bill Sementara), Checker Dapur & Diskon Per Item / Persentase
 *  7. Voucher Lanjutan (Min. Belanja, Diskon % + Maks. Potongan, Kuota Pakai)
 *  8. Reservasi Meja (Status BOOKED + Check-In & Link WhatsApp)
 *  9. Analitik Jam Ramai (Peak Hour), Menu Paling Menguntungkan & Laporan Waste
 * 10. Full Cleanup Merge Error: Jurnal Hybrid, QR Self-Order, Absensi & Stock Opname
 * 11. Unduh Aplikasi (APK / WebAPK PWA), Setup Auto-Logout (Anti-Logout Refresh) & Tombol Refresh
 * 12. Fix Blank Putih saat Refresh Chrome HP (Safe Session Restore, Blank-Screen Fallback,
 *     Scope Manifest Subpath GitHub Pages, Throttled MutationObserver & Safe Init Wrapper)
 * 13. Hardening Blank Putih v3.05: Isolasi Snapshot per Path GitHub Pages, Crash-Loop Breaker,
 *     Recursive User Snapshot (Anti-Loss Nested Permissions), Validasi Visual Konten Nyata,
 *     Rollback Reveal Shell, Error/Resource Capture & Panel Recovery Inline Zero-CSS
 * 14. Hardening v3.06: Guard Anti Double-Load Script, Diagnostik Lanjutan Panel Recovery
 *     (Deteksi Duplikat Tag pos-fnb-addons.js, Status Online/SW/Chart/Supabase/appState/DOM Host)
 *     & Toleransi Waktu Muat untuk Koneksi HP Lambat
 * ============================================================================ */

(function () {
  "use strict";

  // Guard anti double-load agar jika index.html memuat pos-fnb-addons.js lebih dari sekali
  // tidak terjadi duplikasi listener, observer, atau polling timer.
  if (window.__ARTUR_FNB_LOADED__) {
    return;
  }
  window.__ARTUR_FNB_LOADED__ = true;

  const ARTUR_FNB_VERSION = "23.12.2026.3.06";
  const ARTUR_FNB_BUILD_DATE = "2026-12-23";
  window.ARTUR_FNB_VERSION = ARTUR_FNB_VERSION;

  const FNB_CACHE_PREFIX = "ARTUR_FNB_CACHE_V2_";
  const AUTOLOGOUT_CFG_KEY = "ARTUR_POS_AUTOLOGOUT_CFG_V1";
  const SESSION_SNAP_KEY = "ARTUR_POS_SESSION_SNAP_V1";
  const EXPLICIT_LOGOUT_KEY = "ARTUR_POS_EXPLICIT_LOGOUT_V1";
  const BOOT_PENDING_KEY = "ARTUR_POS_BOOT_PENDING_V1";
  const CURRENT_APP_PATH = String(window.location.pathname || "/");
  const DEFAULT_SUPA_URL = "https://hzhvldpfzivjkkffzayl.supabase.co";
  const DEFAULT_SUPA_KEY =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh6aHZsZHBmeml2amtrZmZ6YXlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYzNzM0ODIsImV4cCI6MjA5MTk0OTQ4Mn0.3R0s6s91X7V-9k-3N7lW0p_f2j5k_p9q3m6z8x2w4v0";

  const CUSTOM_TAB_IDS = [
    "fnb_tables",
    "fnb_kds",
    "crm_members",
    "fnb_vouchers",
    "fnb_stock_opname",
    "fnb_attendance",
    "fnb_shift",
    "fnb_analytics"
  ];

  const fnbState = {
    initialized: false,
    bootStartedAt: Date.now(),
    activeTenantId: null,
    isAddonViewActive: false,
    activeTableAreaFilter: "ALL",
    licenseExpiryWarnedKey: null,
    tables: [],
    openBills: [],
    kdsOrders: [],
    activeBillIdForPos: null,
    splitPartialContext: null,
    recentlyPaidBillIds: new Map(), // billId -> timestamp (anti race-condition polling)
    recentlyClearedTableNumbers: new Map(), // table_number -> timestamp (anti meja kembali TERISI saat polling)
    selectedTableId: null,
    selectedMemberId: null,
    redeemPointsUsed: 0,
    realtimeChannel: null,
    subscribedTenantId: null,
    kdsTimerInterval: null,
    pollingInterval: null,
    domWatchTimer: null,
    domObserver: null,
    audioCtx: null,
    audioUnlocked: false,
    alertedCallTableIds: new Set(),
    alertedQrOrderIds: new Set(),
    activeBannerAlert: null,
    verifiedLicenseMeta: null,
    processedBomBillIds: new Set(),
    activeAnalyticsPeriod: "MONTH",
    activePreBillId: null,
    pollTickCount: 0,
    catalogSyncInFlight: false,
    catalogSyncDirty: false,
    lastCatalogSyncAt: 0,
    _opnameStream: null,
    _opnameScanTimer: null,
    deferredInstallPrompt: null,
    autoLogoutInterval: null,
    autoLogoutWarnInterval: null,
    autoLogoutWarnActive: false,
    autoLogoutListenersAttached: false,
    isLoggingOutExplicitly: false,
    explicitLogoutAt: 0,
    lastActivityWriteMs: 0,
    restoredSessionOnThisLoad: false,
    didHideLoginEl: false,
    isRefreshing: false,
    lastRefreshedAt: null,
    bootErrors: [],
    bootHealthyMarked: false,
    recoveryPanelDismissed: false,
    safeBootBypassed: false,
    earlyRestoreAttempted: false
  };

  // Helper eksekusi aman agar satu error di HP/WebView tidak menghentikan bootstrap seluruh aplikasi
  function safeRun(fn) {
    try {
      fn();
    } catch (e) {}
  }

  function recordBootError(rawMsg) {
    try {
      const msg = String(rawMsg || "").trim();
      if (!msg) return;
      if (/ResizeObserver loop/i.test(msg)) return;
      const clipped = msg.length > 260 ? msg.slice(0, 260) + "..." : msg;
      if (!fnbState.bootErrors.includes(clipped)) {
        fnbState.bootErrors.push(clipped);
        if (fnbState.bootErrors.length > 5) fnbState.bootErrors.shift();
      }
    } catch (e) {}
  }

  function attachGlobalErrorCapture() {
    safeRun(() => {
      window.addEventListener(
        "error",
        (ev) => {
          try {
            const target = ev && ev.target;
            if (target && (target.tagName === "SCRIPT" || target.tagName === "LINK")) {
              const src = target.src || target.href || "";
              if (src) recordBootError(`Gagal memuat resource (${target.tagName}): ${src}`);
              return;
            }
            const msg = ev?.message || ev?.error?.message || "";
            if (msg) {
              const loc = ev?.filename ? ` [${ev.filename.split("/").pop()}:${ev.lineno || 0}]` : "";
              recordBootError(`JS Error: ${msg}${loc}`);
            }
          } catch (e) {}
        },
        true
      );
      window.addEventListener("unhandledrejection", (ev) => {
        try {
          const reason = ev?.reason;
          const msg = typeof reason === "string" ? reason : reason?.message || "";
          if (msg) recordBootError(`Promise Error: ${msg}`);
        } catch (e) {}
      });
    });
  }

  attachGlobalErrorCapture();

  function isSafeModeRequested() {
    try {
      const sp = new URLSearchParams(window.location.search);
      return sp.get("safe") === "1" || sp.get("safe_mode") === "1" || sp.get("reset_session") === "1";
    } catch (e) {
      return false;
    }
  }

  function readBootPendingState() {
    try {
      const raw = localStorage.getItem(BOOT_PENDING_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function markBootPending(failed = false) {
    try {
      localStorage.setItem(
        BOOT_PENDING_KEY,
        JSON.stringify({ at: Date.now(), path: CURRENT_APP_PATH, failed: Boolean(failed) })
      );
    } catch (e) {}
  }

  function clearBootPending() {
    try {
      const cur = readBootPendingState();
      if (!cur || cur.path === CURRENT_APP_PATH) {
        localStorage.removeItem(BOOT_PENDING_KEY);
      }
      fnbState.bootHealthyMarked = true;
    } catch (e) {}
  }

  // Pulihkan sessionStorage lebih awal (sebelum DOMContentLoaded) jika sesi masih aktif,
  // berasal dari path aplikasi yang sama, tidak dalam mode safe/reset, dan tidak mengalami blank pada muatan sebelumnya.
  function earlyRestoreSessionStorageOnly() {
    try {
      if (new URLSearchParams(window.location.search).get("qr_table")) return;

      if (isSafeModeRequested()) {
        fnbState.safeBootBypassed = true;
        try {
          localStorage.removeItem(SESSION_SNAP_KEY);
          localStorage.removeItem(BOOT_PENDING_KEY);
          localStorage.setItem(EXPLICIT_LOGOUT_KEY, "1");
          sessionStorage.clear();
        } catch (e) {}
        return;
      }

      const pending = readBootPendingState();
      if (
        pending &&
        pending.failed &&
        pending.path === CURRENT_APP_PATH &&
        Date.now() - Number(pending.at || 0) < 300000
      ) {
        // Pemutus crash-loop: refresh sebelumnya berakhir blank putih -> lewati restore sesi otomatis
        fnbState.safeBootBypassed = true;
        try {
          localStorage.removeItem(SESSION_SNAP_KEY);
          localStorage.removeItem(BOOT_PENDING_KEY);
        } catch (e) {}
        return;
      }

      if (localStorage.getItem(EXPLICIT_LOGOUT_KEY) === "1") return;
      const rawSnap = localStorage.getItem(SESSION_SNAP_KEY);
      if (!rawSnap) return;
      const snap = JSON.parse(rawSnap);
      if (!snap || typeof snap !== "object") return;

      // Cegah kontaminasi sesi antar repo di domain yang sama (mis. arturpos.github.io/v4.1 vs /v4.2)
      if (snap.appPath && snap.appPath !== CURRENT_APP_PATH) return;
      if (!snap.sessionEntries || typeof snap.sessionEntries !== "object") return;

      // Periksa apakah batas waktu idle auto-logout sudah terlewati sebelum restore
      let cfg = null;
      try {
        const rawCfg = localStorage.getItem(AUTOLOGOUT_CFG_KEY);
        if (rawCfg) cfg = JSON.parse(rawCfg);
      } catch (e) {}
      const enabled = cfg && typeof cfg.enabled === "boolean" ? cfg.enabled : true;
      const rawMin = Number(cfg?.timeoutMinutes ?? 30);
      const timeoutMinutes = Number.isFinite(rawMin) && rawMin >= 0 ? Math.min(1440, Math.round(rawMin)) : 30;
      const lastMs = Number(snap.lastActivityAt || snap.savedAt || 0);
      if (enabled && timeoutMinutes > 0 && lastMs > 0 && Date.now() - lastMs >= timeoutMinutes * 60000) {
        return;
      }

      const keys = Object.keys(snap.sessionEntries);
      if (!keys.length) return;
      fnbState.earlyRestoreAttempted = true;
      keys.forEach((k) => {
        if (sessionStorage.getItem(k) === null) {
          sessionStorage.setItem(k, snap.sessionEntries[k]);
        }
      });
    } catch (e) {}
  }

  earlyRestoreSessionStorageOnly();

  // ==========================================================================
  // 1. HELPER AKSES CORE STATE & TENANT ISOLATION
  // ==========================================================================
  function getCoreAppState() {
    try {
      if (typeof appState !== "undefined" && appState) return appState;
    } catch (e) {}
    if (window.appState) return window.appState;
    try {
      const raw = localStorage.getItem("ARTUR_POS_ENTERPRISE_V3");
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return null;
  }

  function getSupaClient() {
    try {
      if (typeof supabaseClient !== "undefined" && supabaseClient) return supabaseClient;
    } catch (e) {}
    if (window.supabaseClient) return window.supabaseClient;
    if (window.supabase && typeof window.supabase.createClient === "function") {
      try {
        const st = getCoreAppState();
        const url = (st?.config?.supabaseUrl || DEFAULT_SUPA_URL).trim();
        const key = (st?.config?.supabaseKey || DEFAULT_SUPA_KEY).trim();
        if (url && key) {
          window.supabaseClient = window.supabase.createClient(url, key);
          return window.supabaseClient;
        }
      } catch (e) {}
    }
    return null;
  }

  function getFnbTenantId() {
    const st = getCoreAppState();
    const rawCode = st?.license?.code || "DEFAULT_TENANT";
    return String(rawCode).trim().toUpperCase().replace(/^TENANT_/, "");
  }

  function getCurrentDeviceId() {
    const st = getCoreAppState();
    try {
      return (
        st?.deviceId ||
        st?.config?.deviceId ||
        localStorage.getItem("artur_device_id") ||
        "POS-WEB-CLIENT"
      );
    } catch (e) {
      return st?.deviceId || st?.config?.deviceId || "POS-WEB-CLIENT";
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatRupiah(num) {
    return "Rp " + Math.round(Number(num || 0)).toLocaleString("id-ID");
  }

  function getActiveTabName() {
    try {
      if (typeof currentTab !== "undefined" && currentTab) return currentTab;
    } catch (e) {}
    if (window.currentTab) return window.currentTab;
    return "pos";
  }

  function safePromise(maybePromise) {
    try {
      Promise.resolve(maybePromise).catch(() => {});
    } catch (e) {}
  }

  function persistCoreStateToCloud() {
    try {
      if (typeof saveState === "function") {
        saveState();
        return;
      }
    } catch (e) {}
    try {
      const st = getCoreAppState();
      if (st) {
        st._lastUpdatedAt = Date.now();
        localStorage.setItem("ARTUR_POS_ENTERPRISE_V3", JSON.stringify(st));
      }
      if (typeof pushFullCloudSnapshot === "function") {
        pushFullCloudSnapshot(false);
      }
    } catch (e) {}
  }

  function rerenderPosScreen() {
    try {
      if (!fnbState.isAddonViewActive) {
        if (typeof renderCurrentModule === "function") {
          renderCurrentModule();
        }
        return;
      }
      const tab = getActiveTabName();
      if (tab === "fnb_tables") return renderFnbTablesView();
      if (tab === "fnb_kds") return renderFnbKdsView();
      if (tab === "crm_members") return renderCrmMembersView();
      if (tab === "fnb_vouchers") return renderVouchersAndBundlesView();
      if (tab === "fnb_stock_opname") return renderQuickStockOpnameView();
      if (tab === "fnb_attendance") return renderStaffAttendanceView();
      if (tab === "fnb_shift") return renderCashShiftView();
      if (tab === "fnb_analytics") return renderAnalyticsAndWasteView();
      if (typeof renderCurrentModule === "function") {
        renderCurrentModule();
      }
    } catch (e) {}
  }

  // ==========================================================================
  // 2. LIFECYCLE PERGANTIAN LISENSI & CACHE LOKAL PER TENANT
  // ==========================================================================
  function loadFnbLocalCache() {
    const tenant = getFnbTenantId();
    try {
      const raw = localStorage.getItem(FNB_CACHE_PREFIX + tenant);
      if (raw) {
        const parsed = JSON.parse(raw);
        fnbState.tables = Array.isArray(parsed.tables) ? parsed.tables : [];
        fnbState.openBills = Array.isArray(parsed.openBills) ? parsed.openBills : [];
        fnbState.kdsOrders = Array.isArray(parsed.kdsOrders) ? parsed.kdsOrders : [];
      } else {
        fnbState.tables = [];
        fnbState.openBills = [];
        fnbState.kdsOrders = [];
      }
    } catch (e) {
      fnbState.tables = [];
      fnbState.openBills = [];
      fnbState.kdsOrders = [];
    }
  }

  function saveFnbLocalCache() {
    const tenant = getFnbTenantId();
    try {
      localStorage.setItem(
        FNB_CACHE_PREFIX + tenant,
        JSON.stringify({
          tables: fnbState.tables,
          openBills: fnbState.openBills,
          kdsOrders: fnbState.kdsOrders
        })
      );
    } catch (e) {}
  }

  function resetFnbMemoryForNewTenant(newTenant) {
    fnbState.activeTenantId = newTenant;
    fnbState.tables = [];
    fnbState.openBills = [];
    fnbState.kdsOrders = [];
    fnbState.activeBillIdForPos = null;
    fnbState.splitPartialContext = null;
    fnbState.recentlyPaidBillIds.clear();
    fnbState.recentlyClearedTableNumbers.clear();
    fnbState.selectedTableId = null;
    fnbState.verifiedLicenseMeta = null;
    fnbState.alertedCallTableIds.clear();
    fnbState.alertedQrOrderIds.clear();
    fnbState.processedBomBillIds.clear();
    fnbState.activePreBillId = null;

    if (fnbState.realtimeChannel) {
      const sb = getSupaClient();
      try {
        if (sb) sb.removeChannel(fnbState.realtimeChannel);
      } catch (e) {}
      fnbState.realtimeChannel = null;
      fnbState.subscribedTenantId = null;
    }

    loadFnbLocalCache();
    ensureFnbAccountingCoa();
    ensureCrmLoyaltyStore();
    syncHybridModeWithLicense();
    verifyPosAccessFromCloud(newTenant);
    setupFnbSupabaseRealtime();

    pullFnbFromCloud(newTenant).then(() => {
      seedDefaultTablesIfEmpty();
      updateSidebarBadges();
      syncProductsCatalogToCloud();
      rerenderPosScreen();
    });
  }

  function checkFnbTenantChangeAndResync() {
    const currentTenant = getFnbTenantId();
    if (!currentTenant || currentTenant === "DEFAULT_TENANT") return;

    if (fnbState.activeTenantId && fnbState.activeTenantId !== currentTenant) {
      resetFnbMemoryForNewTenant(currentTenant);
    } else if (!fnbState.activeTenantId) {
      fnbState.activeTenantId = currentTenant;
    }
  }

  window.onArturLicenseChanged = function (explicitCode) {
    const code = String(explicitCode || getFnbTenantId()).trim().toUpperCase().replace(/^TENANT_/, "");
    if (code) {
      resetFnbMemoryForNewTenant(code);
    }
  };

  // ==========================================================================
  // 2A. KONTROL LISENSI HYBRID & POPUP PERINGATAN MASA AKTIF LISENSI (H-7)
  // ==========================================================================
  async function verifyPosAccessFromCloud(explicitCode) {
    const sb = getSupaClient();
    const st = getCoreAppState();
    const code = String(explicitCode || st?.license?.code || "").trim().toUpperCase();
    if (!sb || !code || code === "DEFAULT_TENANT") return null;

    try {
      const { data, error } = await sb.rpc("verify_pos_access", {
        p_license_key: code,
        p_device_id: getCurrentDeviceId()
      });

      if (!error && data && typeof data === "object") {
        fnbState.verifiedLicenseMeta = data;
        if (st && st.license && data.valid) {
          st.license.moduleTier = data.module_tier || st.license.moduleTier;
          st.license.planType = data.plan_type || st.license.planType;
          st.license.allowHybrid = Boolean(data.allow_hybrid);
          if (data.expires_at) st.license.expiresAt = data.expires_at;
        }
        syncHybridModeWithLicense();
        checkLicenseExpiryPopup(true);
        return data;
      }
    } catch (e) {}
    return null;
  }

  function checkLicenseExpiryPopup(forceShow = false) {
    const st = getCoreAppState();
    const lic = st?.license;
    if (!lic || !lic.code || lic.status === "LIFETIME" || lic.plan === "LIFETIME") return;
    if (!lic.expiresAt) return;

    const msLeft = new Date(lic.expiresAt).getTime() - Date.now();
    const daysLeft = Math.ceil(msLeft / 86400000);
    if (daysLeft > 7) return;

    const warnKey = `${lic.code}_${new Date().toDateString()}`;
    if (!forceShow && fnbState.licenseExpiryWarnedKey === warnKey) return;
    fnbState.licenseExpiryWarnedKey = warnKey;

    if (typeof openModal !== "function") return;
    const isExpired = daysLeft <= 0;
    const waText = encodeURIComponent(
      `Halo Admin ARTUR POS, saya ingin memperpanjang lisensi:\n• Kode: ${lic.code}\n• Outlet: ${st?.config?.storeName || "-"}\n• Sisa Masa Aktif: ${isExpired ? "Sudah Berakhir" : daysLeft + " hari"}`
    );

    openModal(
      `
      <div class="p-6 space-y-4 text-xs">
        <div class="flex items-start justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <div class="flex items-center gap-2.5">
            <span class="w-10 h-10 rounded-xl ${isExpired ? "bg-rose-500/20 text-rose-500" : "bg-amber-500/20 text-amber-500"} flex items-center justify-center text-xl">
              ${isExpired ? "⛔" : "⏳"}
            </span>
            <div>
              <h3 class="text-base font-black ${isExpired ? "text-rose-500" : "text-amber-500"}">
                ${isExpired ? "Masa Aktif Lisensi Sudah Berakhir" : `Lisensi Tinggal ${daysLeft} Hari Lagi`}
              </h3>
              <p class="text-[11px] text-slate-400">Kode: <b class="font-mono">${escapeHtml(lic.code)}</b></p>
            </div>
          </div>
          <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>

        <div class="p-4 rounded-2xl ${isExpired ? "bg-rose-500/10 border-rose-500/30" : "bg-amber-500/10 border-amber-500/30"} border space-y-2 leading-relaxed">
          <p>Masa aktif paket <b>${escapeHtml(lic.plan || "PRO")}</b> Anda ${
        isExpired
          ? `telah berakhir pada <b>${new Date(lic.expiresAt).toLocaleDateString("id-ID")}</b>.`
          : `akan berakhir dalam <b>${daysLeft} hari</b> (tanggal <b>${new Date(lic.expiresAt).toLocaleDateString("id-ID")}</b>).`
      }</p>
          <p class="font-bold pt-1">Cara Memperpanjang Lisensi:</p>
          <ol class="list-decimal pl-4 space-y-1 text-slate-600 dark:text-slate-300">
            <li>Klik tombol <b>Perpanjang via WhatsApp</b> di bawah untuk konfirmasi paket &amp; nominal transfer.</li>
            <li>Setelah pembayaran diverifikasi Admin, masa aktif kode Anda otomatis bertambah di Cloud.</li>
            <li>Klik <b>Cek Status Terbaru</b> agar tanggal baru langsung aktif.</li>
          </ol>
        </div>

        <div class="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" onclick="window.verifyArturHybridLicenseNow().then(() => closeModal())" class="px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 font-extrabold cursor-pointer">
            🔄 Cek Status Terbaru
          </button>
          <a href="https://wa.me/6287726978535?text=${waText}" target="_blank" rel="noopener" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold">
            📲 Perpanjang via WhatsApp
          </a>
          <button type="button" onclick="closeModal()" class="px-4 py-2.5 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Nanti Saja</button>
        </div>
      </div>
    `,
      "max-w-md"
    );
  }

  window.verifyArturHybridLicenseNow = async function () {
    const res = await verifyPosAccessFromCloud();
    if (typeof showToast === "function") {
      if (res && res.valid) {
        const tierLabel = res.module_tier || (res.allow_hybrid ? "HYBRID" : "STANDARD");
        showToast(`Lisensi tersinkron: Paket ${tierLabel} (${res.status || "ACTIVE"})`, "success");
      } else {
        showToast(res?.message || "Gagal memverifikasi lisensi ke server.", "warning");
      }
    }
    rerenderPosScreen();
    return res;
  };

  function isHybridLicenseEligible() {
    const st = getCoreAppState();
    const code = String(st?.license?.code || "").trim().toUpperCase();
    if (!code || code === "DEFAULT_TENANT") return false;

    if (fnbState.verifiedLicenseMeta && String(fnbState.verifiedLicenseMeta.license_code || "").toUpperCase() === code) {
      if (fnbState.verifiedLicenseMeta.valid === false) return false;
      if (typeof fnbState.verifiedLicenseMeta.allow_hybrid === "boolean") {
        return fnbState.verifiedLicenseMeta.allow_hybrid;
      }
    }

    if (typeof st?.license?.allowHybrid === "boolean") {
      return st.license.allowHybrid;
    }

    const tier = String(st?.license?.moduleTier || st?.license?.planType || st?.license?.plan || "")
      .trim()
      .toUpperCase();
    return (
      code.startsWith("ARTUR-HYB") ||
      code.startsWith("HYB-") ||
      code.startsWith("ARTUR-TRIAL") ||
      code.includes("TRIAL") ||
      tier === "HYBRID" ||
      tier === "TRIAL" ||
      tier === "ENTERPRISE"
    );
  }

  function getActiveBusinessMode() {
    const st = getCoreAppState();
    const mode = String(st?.config?.businessMode || st?.businessMode || "RETAIL").toUpperCase();
    if (mode === "HYBRID" && !isHybridLicenseEligible()) {
      return "RETAIL";
    }
    return mode;
  }

  function syncHybridModeWithLicense() {
    const st = getCoreAppState();
    if (!st) return;
    if (!st.config) st.config = {};
    const code = String(st?.license?.code || "").trim().toUpperCase();
    const eligible = isHybridLicenseEligible();

    if ((code.startsWith("ARTUR-HYB") || code.startsWith("HYB-") || st?.license?.moduleTier === "HYBRID") && eligible) {
      if (st.config.businessMode !== "HYBRID") {
        st.config.businessMode = "HYBRID";
        st.businessMode = "HYBRID";
        persistCoreStateToCloud();
      }
    } else if (st.config.businessMode === "HYBRID" && !eligible) {
      st.config.businessMode = "RETAIL";
      st.businessMode = "RETAIL";
      persistCoreStateToCloud();
    }
    injectHybridModeHeaderControl();
  }

  function resolveProductDivision(productOrItem, catalogOverride) {
    if (!productOrItem) return "RETAIL";
    const list = Array.isArray(catalogOverride) ? catalogOverride : (getCoreAppState()?.products || []);
    const prod = list.find((p) => String(p.id) === String(productOrItem.productId || productOrItem.id));
    const explicitDiv = String(productOrItem.itemDivision || prod?.itemDivision || "").toUpperCase();
    if (explicitDiv === "FNB" || explicitDiv === "RETAIL") return explicitDiv;

    const hasBom = Array.isArray(prod?.bom) && prod.bom.length > 0;
    const hasMods = Array.isArray(prod?.modifiers) && prod.modifiers.length > 0;
    const skuPrefix = String(prod?.sku || productOrItem.sku || "").toUpperCase();
    if (hasBom || hasMods || skuPrefix.startsWith("BEV-") || skuPrefix.startsWith("FOD-")) {
      return "FNB";
    }
    return getActiveBusinessMode() === "FNB" ? "FNB" : "RETAIL";
  }

  window.setArturBusinessMode = function (targetMode) {
    const mode = String(targetMode || "RETAIL").toUpperCase();
    const st = getCoreAppState();
    if (!st) return;

    if (mode === "HYBRID" && !isHybridLicenseEligible()) {
      if (typeof openModal === "function") {
        openModal(
          `
          <div class="p-6 space-y-4 text-xs">
            <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div class="flex items-center gap-2.5">
                <span class="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-500 flex items-center justify-center text-lg">👑</span>
                <div>
                  <h3 class="text-base font-black">Paket Lisensi Hybrid Retail &amp; F&amp;B</h3>
                  <p class="text-[11px] text-slate-400">Fitur Enterprise (Konsep Minimarket + Coffee Corner)</p>
                </div>
              </div>
              <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
            </div>
            <div class="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2 text-slate-700 dark:text-slate-200 leading-relaxed">
              <p>Lisensi Anda saat ini (<b class="font-mono">${escapeHtml(st?.license?.code || "-")}</b>) terdaftar pada <b>Paket Standard</b>.</p>
              <p>Mode <b>Hybrid (Ritel + F&amp;B Corner)</b> menggabungkan kasir ritel &amp; olahan kopi/makanan dalam <b>1 struk</b>, memisahkan tiket KDS otomatis hanya untuk menu olahan, serta memisahkan Jurnal Pendapatan &amp; HPP divisi Ritel vs F&amp;B.</p>
            </div>
            <div class="flex flex-wrap justify-end gap-2 pt-2">
              <button type="button" onclick="window.verifyArturHybridLicenseNow().then(() => closeModal())" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-extrabold cursor-pointer">🔄 Sinkronkan Ulang</button>
              <a href="https://arturposslagshipstore.netlify.app" target="_blank" rel="noopener" class="px-4 py-2 rounded-xl bg-amber-500 text-navy-950 font-extrabold">Upgrade ke Hybrid</a>
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Tutup</button>
            </div>
          </div>
        `,
          "max-w-md"
        );
      }
      return;
    }

    if (!st.config) st.config = {};
    st.config.businessMode = mode;
    st.businessMode = mode;
    persistCoreStateToCloud();
    injectHybridModeHeaderControl();
    rerenderPosScreen();
    if (typeof showToast === "function") {
      const label =
        mode === "HYBRID"
          ? "HYBRID (Ritel + F&B Corner)"
          : mode === "FNB"
          ? "F&B / Resto & Cafe"
          : "RITEL / Toko";
      showToast(`Mode Bisnis beralih ke: ${label}`, "success");
    }
  };

  function injectHybridModeHeaderControl() {
    const header = document.querySelector("header");
    if (!header) return;

    const currentMode = getActiveBusinessMode();
    const isHybridEligible = isHybridLicenseEligible();

    let switcher = document.getElementById("artur-hybrid-mode-switcher");
    if (!switcher) {
      switcher = document.createElement("div");
      switcher.id = "artur-hybrid-mode-switcher";
      switcher.className =
        "hidden lg:flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 text-[11px] font-extrabold";

      const rightControls =
        header.querySelector(".flex.items-center.gap-2, .flex.items-center.gap-3") || header.lastElementChild;
      if (rightControls && rightControls.parentNode === header) {
        header.insertBefore(switcher, rightControls);
      } else {
        header.appendChild(switcher);
      }
    }

    const modes = [
      { id: "RETAIL", label: "🛒 Ritel" },
      { id: "FNB", label: "🍽️ F&B" },
      { id: "HYBRID", label: isHybridEligible ? "⚡ Hybrid Ritel+F&B" : "🔒 Hybrid" }
    ];

    switcher.innerHTML = modes
      .map((m) => {
        const active = currentMode === m.id;
        return `<button type="button" onclick="window.setArturBusinessMode('${m.id}')" class="px-2.5 py-1 rounded-lg transition cursor-pointer ${
          active
            ? m.id === "HYBRID"
              ? "bg-gradient-to-r from-amber-500 to-orange-500 text-navy-950 shadow-xs"
              : "bg-navy-900 text-cyanbrand-400 shadow-xs"
            : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
        }">${m.label}</button>`;
      })
      .join("");
  }

  // ==========================================================================
  // 2A-1. UTILITY HEADER BAR (REFRESH, SETUP AUTO-LOGOUT, UNDUH APK)
  // ==========================================================================
  function isSafeHttpUrl(raw) {
    const val = String(raw || "").trim();
    if (!val) return false;
    if (val.startsWith("/")) return true;
    try {
      const parsed = new URL(val);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch (e) {
      return false;
    }
  }

  function getAutoLogoutBadgeText() {
    const cfg = getAutoLogoutConfig();
    if (!cfg.enabled || cfg.timeoutMinutes <= 0) return "OFF";
    return `${cfg.timeoutMinutes}m`;
  }

  function injectHeaderUtilityControls() {
    const header = document.querySelector("header");
    if (!header) return;

    let bar = document.getElementById("artur-header-utility-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "artur-header-utility-bar";
      bar.className = "flex items-center gap-1.5 ml-auto shrink-0";

      const rightControls =
        header.querySelector(".flex.items-center.gap-2, .flex.items-center.gap-3") || header.lastElementChild;
      if (rightControls && rightControls.parentNode === header && rightControls.id !== "artur-hybrid-mode-switcher") {
        header.insertBefore(bar, rightControls);
      } else {
        header.appendChild(bar);
      }
    }

    const badgeTxt = getAutoLogoutBadgeText();
    const lastRefTitle = fnbState.lastRefreshedAt
      ? `Terakhir refresh: ${new Date(fnbState.lastRefreshedAt).toLocaleTimeString("id-ID")}`
      : "Refresh tampilan, perubahan & transaksi";

    bar.innerHTML = `
      <button type="button" id="artur-btn-refresh" onclick="window.fnbActions.refreshAppAndData()" title="${escapeHtml(lastRefTitle)}" class="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-[11px] font-extrabold flex items-center gap-1.5 cursor-pointer transition">
        <span id="artur-btn-refresh-icon" class="inline-block">🔄</span>
        <span class="hidden sm:inline">Refresh</span>
      </button>
      <button type="button" id="artur-btn-autologout" onclick="window.fnbActions.openAutoLogoutSetupModal()" title="Setup Logout Otomatis" class="px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-600 dark:text-amber-300 text-[11px] font-extrabold flex items-center gap-1 cursor-pointer transition">
        <span>⏱️</span>
        <span class="hidden md:inline">Auto-Logout</span>
        <span id="artur-btn-autologout-label" class="px-1.5 py-0.5 rounded-md bg-amber-500/20 font-mono text-[10px] font-black">${escapeHtml(badgeTxt)}</span>
      </button>
      <button type="button" id="artur-btn-download-app" onclick="window.fnbActions.openDownloadAppModal()" title="Unduh Sekarang (Aplikasi / APK)" class="px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 text-[11px] font-black flex items-center gap-1.5 shadow cursor-pointer transition">
        <span>📲</span>
        <span class="hidden sm:inline">Unduh APK</span>
      </button>
    `;
  }

  // ==========================================================================
  // 2A-2. UNDUH APLIKASI (APK) & INSTALL PWA / WEBAPK
  // ==========================================================================
  function isStandaloneApp() {
    try {
      return (
        window.matchMedia("(display-mode: standalone)").matches ||
        window.navigator.standalone === true
      );
    } catch (e) {
      return false;
    }
  }

  function ensureDynamicWebManifest() {
    try {
      const st = getCoreAppState();
      const storeName = st?.config?.storeName || "ARTUR POS";
      const head = document.head || document.getElementsByTagName("head")[0];
      if (!head) return;

      if (!document.querySelector('meta[name="theme-color"]')) {
        const metaTheme = document.createElement("meta");
        metaTheme.name = "theme-color";
        metaTheme.content = "#06b6d4";
        head.appendChild(metaTheme);
      }
      if (!document.querySelector('meta[name="mobile-web-app-capable"]')) {
        const metaMob = document.createElement("meta");
        metaMob.name = "mobile-web-app-capable";
        metaMob.content = "yes";
        head.appendChild(metaMob);
      }
      if (!document.querySelector('meta[name="apple-mobile-web-app-capable"]')) {
        const metaIos = document.createElement("meta");
        metaIos.name = "apple-mobile-web-app-capable";
        metaIos.content = "yes";
        head.appendChild(metaIos);
      }
      if (!document.querySelector('link[rel="manifest"]')) {
        const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#0f172a"/><text x="50%" y="56%" font-size="220" font-family="Arial,sans-serif" font-weight="900" fill="#22d3ee" text-anchor="middle" dominant-baseline="middle">AP</text></svg>`;
        const iconUri = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(iconSvg);

        // Gunakan base directory path agar aman di subfolder GitHub Pages (mis. /nama-repo/)
        const pathname = window.location.pathname || "/";
        const baseDirPath = pathname.endsWith("/")
          ? pathname
          : pathname.includes(".")
          ? pathname.substring(0, pathname.lastIndexOf("/") + 1)
          : pathname + "/";
        const startUrl = window.location.origin + pathname;
        const scopeUrl = window.location.origin + baseDirPath;

        const manifestObj = {
          name: `${storeName} — ARTUR POS`,
          short_name: "ARTUR POS",
          description: "Aplikasi Kasir POS, F&B, KDS & Inventori",
          start_url: startUrl,
          scope: scopeUrl,
          display: "standalone",
          orientation: "any",
          background_color: "#0f172a",
          theme_color: "#06b6d4",
          icons: [
            { src: iconUri, sizes: "192x192", type: "image/svg+xml", purpose: "any maskable" },
            { src: iconUri, sizes: "512x512", type: "image/svg+xml", purpose: "any maskable" }
          ]
        };
        // Gunakan data URI agar tidak meninggalkan blob URL yang menggantung saat refresh di Chrome HP
        const link = document.createElement("link");
        link.rel = "manifest";
        link.id = "artur-dynamic-manifest";
        link.href =
          "data:application/manifest+json;charset=utf-8," + encodeURIComponent(JSON.stringify(manifestObj));
        head.appendChild(link);
      }
    } catch (e) {}
  }

  function setupPwaInstallListener() {
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      fnbState.deferredInstallPrompt = e;
      injectHeaderUtilityControls();
    });
    window.addEventListener("appinstalled", () => {
      fnbState.deferredInstallPrompt = null;
      if (typeof showToast === "function") {
        showToast("🎉 Aplikasi ARTUR POS berhasil terpasang di perangkat Anda!", "success");
      }
      injectHeaderUtilityControls();
    });
  }

  // ==========================================================================
  // 2A-3. SETUP AUTO-LOGOUT & ANTI-LOGOUT SAAT REFRESH BROWSER (AMAN MOBILE)
  // ==========================================================================
  function getAutoLogoutConfig() {
    const st = getCoreAppState();
    let cfg = st?.config?.autoLogoutConfig || null;
    if (!cfg) {
      try {
        const raw = localStorage.getItem(AUTOLOGOUT_CFG_KEY);
        if (raw) cfg = JSON.parse(raw);
      } catch (e) {}
    }
    const enabled = cfg && typeof cfg.enabled === "boolean" ? cfg.enabled : true;
    const rawMin = Number(cfg?.timeoutMinutes ?? 30);
    const timeoutMinutes = Number.isFinite(rawMin) && rawMin >= 0 ? Math.min(1440, Math.round(rawMin)) : 30;
    return { enabled, timeoutMinutes };
  }

  function saveAutoLogoutConfigData(cfg) {
    const clean = {
      enabled: Boolean(cfg.enabled) && Number(cfg.timeoutMinutes) > 0,
      timeoutMinutes: Math.max(0, Math.min(1440, Math.round(Number(cfg.timeoutMinutes || 0))))
    };
    try {
      localStorage.setItem(AUTOLOGOUT_CFG_KEY, JSON.stringify(clean));
    } catch (e) {}
    const st = getCoreAppState();
    if (st) {
      if (!st.config) st.config = {};
      st.config.autoLogoutConfig = clean;
      persistCoreStateToCloud();
    }
    updateSidebarBadges();
    injectHeaderUtilityControls();
    return clean;
  }

  // Clone rekursif aman agar objek nested (mis. permissions/outlet) tidak hilang saat restore sesi
  function sanitizeUserForSnapshot(user, depth = 0) {
    if (!user || typeof user !== "object" || depth > 4) return null;
    if (Array.isArray(user)) {
      return user.slice(0, 50).map((item) => {
        if (item === null || ["string", "number", "boolean"].includes(typeof item)) return item;
        if (typeof item === "object") return sanitizeUserForSnapshot(item, depth + 1);
        return null;
      });
    }
    const copy = {};
    const skipKeys = new Set(["password", "pin", "passcode", "passwordhash", "secret"]);
    Object.keys(user).forEach((k) => {
      if (skipKeys.has(String(k).toLowerCase())) return;
      const val = user[k];
      if (val === null || ["string", "number", "boolean"].includes(typeof val)) {
        copy[k] = val;
      } else if (Array.isArray(val)) {
        copy[k] = sanitizeUserForSnapshot(val, depth + 1);
      } else if (typeof val === "object") {
        const nested = sanitizeUserForSnapshot(val, depth + 1);
        if (nested !== null) copy[k] = nested;
      }
    });
    return Object.keys(copy).length > 0 ? copy : null;
  }

  function findLoginOverlayElement() {
    const knownIds = [
      "login-screen",
      "login-overlay",
      "auth-screen",
      "auth-overlay",
      "pin-login-screen",
      "login-modal",
      "loginModal",
      "auth-modal",
      "login"
    ];
    for (let i = 0; i < knownIds.length; i++) {
      const el = document.getElementById(knownIds[i]);
      if (el) return el;
    }

    const attrMatch = document.querySelector("[data-login-screen], [data-auth-screen]");
    if (attrMatch) return attrMatch;

    // Fallback heuristik hanya jika area modul belum tampil: cari overlay fixed berisi input password
    try {
      const moduleBox = document.getElementById("module-container");
      if (!moduleBox || !isContentActuallyVisible(moduleBox)) {
        const topChildren = document.body ? Array.from(document.body.children) : [];
        for (let i = 0; i < topChildren.length; i++) {
          const el = topChildren[i];
          if (el.id === "artur-blank-recovery-panel") continue;
          const st = window.getComputedStyle(el);
          if ((st.position === "fixed" || st.position === "absolute") && el.querySelector('input[type="password"]')) {
            return el;
          }
        }
      }
    } catch (e) {}

    return null;
  }

  function isElementVisible(el) {
    if (!el) return false;
    try {
      const style = window.getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || 1) > 0;
    } catch (e) {
      return false;
    }
  }

  // Memeriksa visibilitas elemen BESERTA seluruh elemen induknya hingga <html>
  function isElementTreeVisible(el) {
    if (!el) return false;
    try {
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const style = window.getComputedStyle(cur);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          Number(style.opacity || 1) === 0
        ) {
          return false;
        }
        cur = cur.parentElement;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  // Memastikan elemen benar-benar terlihat dan berisi teks atau komponen visual yang memiliki ukuran nyata
  function isContentActuallyVisible(el) {
    if (!el || !isElementTreeVisible(el)) return false;
    try {
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width < 10 || rect.height < 16) return false;
      const text = (el.innerText || el.textContent || "").trim();
      if (text.length > 0) return true;
      const visual = el.querySelector("button, input, select, textarea, table, img, canvas, svg, video, iframe");
      if (visual) {
        const vr = visual.getBoundingClientRect();
        return vr.width > 10 && vr.height > 10;
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  function hasAnyVisiblePageUi() {
    try {
      if (!document.body) return false;
      const loginEl = findLoginOverlayElement();
      if (loginEl && isContentActuallyVisible(loginEl)) return true;

      const moduleBox = document.getElementById("module-container");
      if (moduleBox && isContentActuallyVisible(moduleBox)) return true;

      const mainEl = document.querySelector("main");
      if (mainEl && isContentActuallyVisible(mainEl)) return true;

      const ignoredIds = new Set([
        "artur-blank-recovery-panel",
        "fnb-floating-alert-banner",
        "fnb-low-stock-banner"
      ]);
      return Array.from(document.body.children).some((child) => {
        if (!child || ignoredIds.has(child.id || "")) return false;
        if (child.tagName === "SCRIPT" || child.tagName === "STYLE" || child.tagName === "NOSCRIPT") return false;
        return isContentActuallyVisible(child);
      });
    } catch (e) {
      return true;
    }
  }

  // Menghindari menghapus class `hidden` pada elemen responsif (seperti drawer sidebar HP `hidden md:flex`)
  function hasResponsiveDisplayClass(el) {
    if (!el || !el.classList) return false;
    return Array.from(el.classList).some((cls) =>
      /^(sm|md|lg|xl|2xl):(block|flex|grid|inline-flex|inline-block|table)$/.test(cls)
    );
  }

  // Membuka kontainer induk utama secara aman dengan catatan rollback jika render gagal
  function revealAppShellIfSafe(appShell, loginEl, rollbackList) {
    if (!appShell) return;
    let cur = appShell;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (loginEl && (cur === loginEl || cur.contains(loginEl))) break;
      if (!hasResponsiveDisplayClass(cur)) {
        try {
          const style = window.getComputedStyle(cur);
          const hadHidden = Boolean(cur.classList && cur.classList.contains("hidden"));
          const prevDisplay = cur.style.display;
          const prevVisibility = cur.style.visibility;
          const prevOpacity = cur.style.opacity;
          let modified = false;

          if (style.display === "none") {
            cur.style.display = "";
            modified = true;
          }
          if (hadHidden) {
            cur.classList.remove("hidden");
            modified = true;
          }
          if (style.visibility === "hidden") {
            cur.style.visibility = "";
            modified = true;
          }
          if (Number(style.opacity || 1) === 0) {
            cur.style.opacity = "";
            modified = true;
          }

          if (modified && Array.isArray(rollbackList)) {
            rollbackList.push({ el: cur, hadHidden, prevDisplay, prevVisibility, prevOpacity });
          }
        } catch (e) {}
      }
      cur = cur.parentElement;
    }
  }

  function rollbackRevealedShell(rollbackList) {
    if (!Array.isArray(rollbackList)) return;
    rollbackList.forEach((entry) => {
      try {
        if (entry.hadHidden) entry.el.classList.add("hidden");
        entry.el.style.display = entry.prevDisplay;
        entry.el.style.visibility = entry.prevVisibility;
        entry.el.style.opacity = entry.prevOpacity;
      } catch (e) {}
    });
  }

  function detectActiveLoggedInUser() {
    const st = getCoreAppState();
    try {
      if (typeof currentUser !== "undefined" && currentUser) return currentUser;
    } catch (e) {}
    if (window.currentUser) return window.currentUser;
    if (window.loggedInUser) return window.loggedInUser;
    if (window.activeUser) return window.activeUser;
    if (st?.currentUser) return st.currentUser;
    if (st?.activeUser) return st.activeUser;
    if (st?.auth?.user) return st.auth.user;
    return null;
  }

  function isUserCurrentlyLoggedIn() {
    // Jika layar login masih benar-benar tampil di layar, pengguna belum berada di dashboard utama
    const loginEl = findLoginOverlayElement();
    if (loginEl && isContentActuallyVisible(loginEl)) return false;

    if (detectActiveLoggedInUser()) return true;

    const moduleBox = document.getElementById("module-container");
    if (moduleBox && isContentActuallyVisible(moduleBox)) {
      return true;
    }

    const nav = document.getElementById("sidebar-nav");
    return Boolean(nav && isContentActuallyVisible(nav));
  }

  function readSessionSnapshot() {
    try {
      const raw = localStorage.getItem(SESSION_SNAP_KEY);
      if (!raw) return null;
      const snap = JSON.parse(raw);
      if (!snap || typeof snap !== "object") return null;
      if (snap.appPath && snap.appPath !== CURRENT_APP_PATH) return null;
      return snap;
    } catch (e) {
      return null;
    }
  }

  function captureActiveUserSessionSafely(touchActivity = false) {
    const loggedIn = isUserCurrentlyLoggedIn();
    if (fnbState.isLoggingOutExplicitly) {
      // Reset flag logout jika user benar-benar sudah login ulang tanpa refresh halaman
      if (loggedIn && Date.now() - fnbState.explicitLogoutAt > 2500) {
        fnbState.isLoggingOutExplicitly = false;
        try {
          localStorage.removeItem(EXPLICIT_LOGOUT_KEY);
        } catch (e) {}
      } else {
        return;
      }
    }
    try {
      if (localStorage.getItem(EXPLICIT_LOGOUT_KEY) === "1") return;
    } catch (e) {}
    if (!loggedIn) return;

    const existing = readSessionSnapshot() || {};
    const userObj = detectActiveLoggedInUser();
    const sessionEntries = {};
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (!key) continue;
        const val = sessionStorage.getItem(key);
        if (typeof val === "string" && val.length <= 20000) {
          sessionEntries[key] = val;
        }
      }
    } catch (e) {}

    const nowMs = Date.now();
    const snap = {
      appPath: CURRENT_APP_PATH,
      user: sanitizeUserForSnapshot(userObj) || existing.user || null,
      sessionEntries: Object.keys(sessionEntries).length > 0 ? sessionEntries : existing.sessionEntries || {},
      savedAt: nowMs,
      lastActivityAt: touchActivity ? nowMs : Number(existing.lastActivityAt || nowMs)
    };
    try {
      localStorage.setItem(SESSION_SNAP_KEY, JSON.stringify(snap));
    } catch (e) {}
  }

  function touchSessionActivity(force = false) {
    if (fnbState.autoLogoutWarnActive && !force) return;
    const loggedIn = isUserCurrentlyLoggedIn();

    if (fnbState.isLoggingOutExplicitly) {
      if (loggedIn && Date.now() - fnbState.explicitLogoutAt > 2500) {
        fnbState.isLoggingOutExplicitly = false;
        try {
          localStorage.removeItem(EXPLICIT_LOGOUT_KEY);
        } catch (e) {}
      } else {
        return;
      }
    }

    const nowMs = Date.now();
    if (!force && nowMs - fnbState.lastActivityWriteMs < 4000) return;
    fnbState.lastActivityWriteMs = nowMs;

    if (loggedIn) {
      try {
        localStorage.removeItem(EXPLICIT_LOGOUT_KEY);
      } catch (e) {}
      captureActiveUserSessionSafely(true);
    }
  }

  function applyRestoredUserToHost(snap) {
    if (!snap || fnbState.safeBootBypassed) return;
    if (snap.appPath && snap.appPath !== CURRENT_APP_PATH) return;

    try {
      if (snap.sessionEntries && typeof snap.sessionEntries === "object") {
        Object.keys(snap.sessionEntries).forEach((k) => {
          if (sessionStorage.getItem(k) === null) {
            sessionStorage.setItem(k, snap.sessionEntries[k]);
          }
        });
      }
    } catch (e) {}

    if (!snap.user) return;

    const assignedWindowUser = !window.currentUser;
    let assignedGlobalUser = false;
    let assignedStateUser = false;
    const st = getCoreAppState();
    const rollbackList = [];

    try {
      if (assignedWindowUser) window.currentUser = snap.user;
    } catch (e) {}
    try {
      if (typeof currentUser !== "undefined" && !currentUser) {
        currentUser = snap.user;
        assignedGlobalUser = true;
      }
    } catch (e) {}
    if (st && !st.currentUser && !st.activeUser) {
      st.currentUser = snap.user;
      assignedStateUser = true;
    }

    const loginEl = findLoginOverlayElement();
    const moduleBox = document.getElementById("module-container");
    const contentEl = moduleBox || document.querySelector("main");

    // Jika shell utama sama sekali belum ada di DOM, tunggu siklus berikutnya tanpa mengubah loginEl
    if (!contentEl) {
      if (assignedWindowUser) safeRun(() => (window.currentUser = null));
      if (assignedGlobalUser) safeRun(() => { if (typeof currentUser !== "undefined") currentUser = null; });
      if (assignedStateUser && st) delete st.currentUser;
      return;
    }

    // Buka kontainer induk utama jika tersembunyi tanpa mengganggu class responsif HP
    if (!isElementTreeVisible(contentEl)) {
      revealAppShellIfSafe(contentEl, loginEl, rollbackList);
    }

    // Jika kontainer modul belum terisi secara visual, coba jalankan fungsi render dari host
    if (moduleBox && !isContentActuallyVisible(moduleBox)) {
      try {
        if (typeof renderCurrentModule === "function") {
          renderCurrentModule();
        } else if (typeof window.renderCurrentModule === "function") {
          window.renderCurrentModule();
        }
      } catch (e) {
        recordBootError(`Restore Render Error: ${e?.message || e}`);
      }
    }

    // Pastikan konten utama benar-benar tampil & memiliki ukuran/isi nyata sebelum menyembunyikan login
    const shellReady = Boolean(
      contentEl &&
        isContentActuallyVisible(contentEl) &&
        (!loginEl || !loginEl.contains(contentEl))
    );

    if (shellReady) {
      if (loginEl && isElementVisible(loginEl)) {
        loginEl.classList.add("hidden");
        loginEl.style.display = "none";
        fnbState.didHideLoginEl = true;
      }
      clearBootPending();
      removeBlankScreenRecoveryPanel();
    } else {
      // Kembalikan kondisi semula jika host belum mampu merender shell utama dengan benar
      rollbackRevealedShell(rollbackList);
      try {
        if (assignedWindowUser) window.currentUser = null;
      } catch (e) {}
      try {
        if (assignedGlobalUser && typeof currentUser !== "undefined") currentUser = null;
      } catch (e) {}
      if (assignedStateUser && st) {
        delete st.currentUser;
      }
    }
  }

  function removeBlankScreenRecoveryPanel() {
    safeRun(() => {
      document.getElementById("artur-blank-recovery-panel")?.remove();
    });
  }

  function collectBlankScreenDiagnostics() {
    const diag = {
      online: typeof navigator !== "undefined" ? navigator.onLine : true,
      readyState: document.readyState || "unknown",
      addonScripts: [],
      hasAppState: false,
      hasSupabase: false,
      hasChart: false,
      hasLoginEl: false,
      hasModuleContainer: false,
      hasSidebarNav: false,
      hasMainEl: false,
      bodyChildCount: 0,
      hasSwController: false
    };
    try {
      const scripts = Array.from(document.querySelectorAll("script[src]"));
      diag.addonScripts = scripts
        .map((s) => s.getAttribute("src") || s.src || "")
        .filter((src) => /pos-fnb-addons\.js/i.test(src));
    } catch (e) {}
    try {
      diag.hasAppState = Boolean((typeof appState !== "undefined" && appState) || window.appState);
    } catch (e) {
      diag.hasAppState = Boolean(window.appState);
    }
    try {
      diag.hasSupabase = Boolean(window.supabase || window.supabaseClient);
    } catch (e) {}
    try {
      diag.hasChart = typeof window.Chart !== "undefined";
    } catch (e) {}
    try {
      diag.hasLoginEl = Boolean(findLoginOverlayElement());
      diag.hasModuleContainer = Boolean(document.getElementById("module-container"));
      diag.hasSidebarNav = Boolean(document.getElementById("sidebar-nav"));
      diag.hasMainEl = Boolean(document.querySelector("main"));
      diag.bodyChildCount = document.body ? document.body.children.length : 0;
    } catch (e) {}
    try {
      diag.hasSwController = Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
    } catch (e) {}
    return diag;
  }

  // Panel pemulihan & diagnostik zero-CSS (tidak tergantung Tailwind / CDN) saat layar Chrome HP putih
  function showBlankScreenRecoveryPanel() {
    if (fnbState.recoveryPanelDismissed) return;
    if (document.getElementById("artur-blank-recovery-panel")) return;
    if (!document.body) return;

    let hasBusinessData = false;
    try {
      hasBusinessData = Boolean(localStorage.getItem("ARTUR_POS_ENTERPRISE_V3"));
    } catch (e) {}

    const diag = collectBlankScreenDiagnostics();
    const hasDupAddon = diag.addonScripts.length > 1;

    const dupWarnHtml = hasDupAddon
      ? `<div style="margin-top:10px;padding:9px 10px;border-radius:10px;background:#fffbeb;border:1px solid #fcd34d;color:#92400e;font-size:11px;line-height:1.45;text-align:left;word-break:break-word;">
          <div style="font-weight:800;margin-bottom:3px;">⚠️ Terdeteksi ${diag.addonScripts.length}x tag pos-fnb-addons.js di index.html:</div>
          ${diag.addonScripts.map((src) => `<div style="font-family:monospace;">• ${escapeHtml(src)}</div>`).join("")}
          <div style="margin-top:3px;">Sisakan hanya 1 tag script agar tidak bentrok.</div>
        </div>`
      : "";

    const chip = (label, ok, valText) =>
      `<span style="display:inline-block;padding:3px 7px;border-radius:6px;font-family:monospace;font-size:10px;font-weight:700;background:${
        ok ? "#ecfdf5" : "#fff1f2"
      };color:${ok ? "#065f46" : "#9f1239"};border:1px solid ${ok ? "#a7f3d0" : "#fecdd3"};">${escapeHtml(
        label
      )}: ${escapeHtml(valText)}</span>`;

    const domSummary = [
      diag.hasLoginEl ? "login" : null,
      diag.hasModuleContainer ? "module" : null,
      diag.hasMainEl ? "main" : null,
      diag.hasSidebarNav ? "sidebar" : null
    ]
      .filter(Boolean)
      .join("/") || `0 (${diag.bodyChildCount} node)`;

    const diagHtml = `
      <div style="margin-top:10px;padding:9px 10px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;text-align:left;">
        <div style="font-size:10px;font-weight:800;color:#475569;margin-bottom:5px;text-transform:uppercase;letter-spacing:.03em;">Diagnostik Cepat Perangkat:</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">
          ${chip("Net", diag.online, diag.online ? "Online" : "Offline")}
          ${chip("DOM", diag.readyState === "complete", diag.readyState)}
          ${chip("Chart", diag.hasChart, diag.hasChart ? "OK" : "Gagal")}
          ${chip("Supa", diag.hasSupabase, diag.hasSupabase ? "OK" : "Kosong")}
          ${chip("State", diag.hasAppState, diag.hasAppState ? "OK" : "Kosong")}
          ${chip("Addon", diag.addonScripts.length === 1, diag.addonScripts.length + "x")}
          ${chip("Shell", diag.hasLoginEl || diag.hasModuleContainer || diag.hasMainEl, domSummary)}
          <span id="artur-diag-sw-chip" style="display:inline-block;padding:3px 7px;border-radius:6px;font-family:monospace;font-size:10px;font-weight:700;background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;">SW: ${
            diag.hasSwController ? "Aktif" : "Cek..."
          }</span>
        </div>
      </div>
    `;

    const errHtml =
      fnbState.bootErrors.length > 0
        ? `<div style="margin-top:10px;padding:10px;border-radius:10px;background:#fff1f2;border:1px solid #fecdd3;color:#9f1239;font-family:monospace;font-size:11px;line-height:1.45;text-align:left;word-break:break-word;max-height:140px;overflow:auto;">
            <div style="font-weight:700;margin-bottom:4px;">Detail Error Terdeteksi:</div>
            ${fnbState.bootErrors.map((e) => `<div>• ${escapeHtml(e)}</div>`).join("")}
          </div>`
        : `<div style="margin-top:10px;padding:10px;border-radius:10px;background:#f1f5f9;border:1px solid #cbd5e1;color:#334155;font-size:12px;line-height:1.45;text-align:left;">
            Tidak ada error runtime yang tertangkap dari <code>pos-fnb-addons.js</code>. Kemungkinan penyebab: cache Service Worker lama, script/CDN di <code>index.html</code> gagal dimuat di koneksi HP, atau struktur ID kontainer utama belum tampil.
          </div>`;

    const panel = document.createElement("div");
    panel.id = "artur-blank-recovery-panel";
    panel.setAttribute(
      "style",
      "position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:#0f172a;display:flex;align-items:center;justify-content:center;padding:16px;overflow-y:auto;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-sizing:border-box;"
    );

    panel.innerHTML = `
      <div style="width:100%;max-width:420px;max-height:92vh;overflow-y:auto;background:#ffffff;border-radius:18px;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,0.45);box-sizing:border-box;text-align:center;">
        <div style="width:48px;height:48px;border-radius:14px;background:#fef3c7;color:#b45309;display:flex;align-items:center;justify-content:center;font-size:24px;margin:0 auto 10px;">⚠️</div>
        <h2 style="margin:0;font-size:17px;font-weight:800;color:#0f172a;">Tampilan Belum Termuat</h2>
        <p style="margin:6px 0 0;font-size:12px;color:#475569;line-height:1.5;">
          Halaman ARTUR POS terdeteksi kosong saat dibuka/di-refresh.<br/>
          <span style="font-family:monospace;font-size:11px;color:#64748b;">v${escapeHtml(ARTUR_FNB_VERSION)} • ${escapeHtml(CURRENT_APP_PATH)}</span>
        </p>
        ${errHtml}
        ${dupWarnHtml}
        ${diagHtml}
        <div style="margin-top:10px;font-size:11px;color:${hasBusinessData ? "#047857" : "#64748b"};font-weight:600;">
          ${hasBusinessData ? "✅ Data transaksi & produk lokal Anda tetap aman (tidak ikut terhapus)." : "ℹ️ Tidak ada cache lokal produk yang tersimpan di perangkat ini."}
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:14px;">
          <button type="button" id="artur-btn-recover-clean" style="width:100%;padding:12px 14px;border:none;border-radius:12px;background:#0891b2;color:#ffffff;font-weight:800;font-size:13px;cursor:pointer;">
            🔄 Reload Bersih (Reset Sesi &amp; Cache)
          </button>
          <div style="display:flex;gap:8px;">
            <button type="button" id="artur-btn-recover-simple" style="flex:1;padding:10px 12px;border:1px solid #cbd5e1;border-radius:12px;background:#f8fafc;color:#0f172a;font-weight:700;font-size:12px;cursor:pointer;">
              ↻ Refresh Biasa
            </button>
            <button type="button" id="artur-btn-recover-close" style="flex:1;padding:10px 12px;border:1px solid #cbd5e1;border-radius:12px;background:#f8fafc;color:#475569;font-weight:700;font-size:12px;cursor:pointer;">
              ✕ Tutup Panel
            </button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(panel);
    panel.querySelector("#artur-btn-recover-clean")?.addEventListener("click", () => {
      window.fnbActions.recoverFromBlankScreen(true);
    });
    panel.querySelector("#artur-btn-recover-simple")?.addEventListener("click", () => {
      window.location.reload();
    });
    panel.querySelector("#artur-btn-recover-close")?.addEventListener("click", () => {
      fnbState.recoveryPanelDismissed = true;
      removeBlankScreenRecoveryPanel();
    });

    safeRun(() => {
      const swChip = panel.querySelector("#artur-diag-sw-chip");
      if (!swChip) return;
      if (!("serviceWorker" in navigator) || typeof navigator.serviceWorker.getRegistrations !== "function") {
        swChip.textContent = "SW: N/A";
        return;
      }
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => {
          const count = Array.isArray(regs) ? regs.length : 0;
          swChip.textContent = count > 0 ? `SW: ${count} aktif` : "SW: 0";
          if (count > 0) {
            swChip.style.background = "#fffbeb";
            swChip.style.color = "#92400e";
            swChip.style.borderColor = "#fcd34d";
          }
        })
        .catch(() => {
          swChip.textContent = "SW: Err";
        });
    });
  }

  // Jaring pengaman anti-blank putih: pulihkan layar login & tampilkan panel diagnostik bila halaman masih kosong
  function ensureNoBlankScreenFallback(allowRecoveryPanel = false) {
    try {
      if (new URLSearchParams(window.location.search).get("qr_table")) return;
      if (document.hidden) return;

      if (hasAnyVisiblePageUi()) {
        clearBootPending();
        removeBlankScreenRecoveryPanel();
        return;
      }

      const loginEl = findLoginOverlayElement();
      if (loginEl && !isContentActuallyVisible(loginEl)) {
        loginEl.classList.remove("hidden");
        loginEl.style.display = "";
        loginEl.style.visibility = "";
        loginEl.style.opacity = "";
        fnbState.didHideLoginEl = false;
      }

      if (hasAnyVisiblePageUi()) {
        clearBootPending();
        removeBlankScreenRecoveryPanel();
        return;
      }

      if (allowRecoveryPanel) {
        const elapsed = Date.now() - Number(fnbState.bootStartedAt || 0);
        if (document.readyState !== "complete" && elapsed < 5500) return;
        markBootPending(true);
        showBlankScreenRecoveryPanel();
      }
    } catch (e) {}
  }

  function restoreSessionOnRefreshIfValid() {
    if (fnbState.safeBootBypassed) {
      if (isSafeModeRequested() && typeof showToast === "function") {
        setTimeout(() => showToast("Mode aman aktif: sesi login di-reset agar tidak blank.", "info"), 700);
      }
      return;
    }

    try {
      if (localStorage.getItem(EXPLICIT_LOGOUT_KEY) === "1") return;
    } catch (e) {}

    const snap = readSessionSnapshot();
    if (!snap) {
      // Simpan snapshot awal jika host memang sudah login
      setTimeout(() => captureActiveUserSessionSafely(true), 600);
      return;
    }

    const cfg = getAutoLogoutConfig();
    const lastMs = Number(snap.lastActivityAt || snap.savedAt || 0);
    const elapsedMs = Date.now() - lastMs;

    if (cfg.enabled && cfg.timeoutMinutes > 0 && lastMs > 0 && elapsedMs >= cfg.timeoutMinutes * 60000) {
      // Sesi benar-benar kadaluarsa karena idle melebihi batas menit
      try {
        localStorage.removeItem(SESSION_SNAP_KEY);
      } catch (e) {}
      if (typeof showToast === "function") {
        setTimeout(() => {
          showToast(`Sesi berakhir otomatis karena tidak ada aktivitas lebih dari ${cfg.timeoutMinutes} menit.`, "warning");
        }, 700);
      }
      return;
    }

    // Tandai proses boot sedang berjalan (hanya akan ditandai failed bila halaman tetap kosong)
    markBootPending(false);

    // Masih dalam masa aktif -> pertahankan sesi & perbarui timestamp aktivitas saat refresh
    fnbState.restoredSessionOnThisLoad = true;
    snap.appPath = CURRENT_APP_PATH;
    snap.lastActivityAt = Date.now();
    try {
      localStorage.setItem(SESSION_SNAP_KEY, JSON.stringify(snap));
    } catch (e) {}

    // Tunggu sebentar jika host belum selesai memuat DOM/script agar tidak memicu render prematur
    const tryRestore = () => {
      if (fnbState.isLoggingOutExplicitly || !fnbState.restoredSessionOnThisLoad) return;
      applyRestoredUserToHost(readSessionSnapshot());
    };

    if (document.readyState === "complete") {
      tryRestore();
    } else {
      window.addEventListener("load", () => setTimeout(tryRestore, 150), { once: true });
      setTimeout(tryRestore, 450);
    }

    setTimeout(() => {
      tryRestore();
      ensureNoBlankScreenFallback(false);
    }, 1200);
  }

  function clearPersistedSessionForLogout() {
    fnbState.isLoggingOutExplicitly = true;
    fnbState.explicitLogoutAt = Date.now();
    fnbState.restoredSessionOnThisLoad = false;
    fnbState.didHideLoginEl = false;
    if (fnbState.autoLogoutWarnInterval) {
      clearInterval(fnbState.autoLogoutWarnInterval);
      fnbState.autoLogoutWarnInterval = null;
    }
    fnbState.autoLogoutWarnActive = false;
    try {
      localStorage.removeItem(SESSION_SNAP_KEY);
      localStorage.removeItem(BOOT_PENDING_KEY);
      localStorage.setItem(EXPLICIT_LOGOUT_KEY, "1");
    } catch (e) {}
  }

  function performControlledLogout(reasonText) {
    clearPersistedSessionForLogout();
    if (typeof closeModal === "function") {
      try {
        closeModal();
      } catch (e) {}
    }

    const hostLogout =
      window._arturOrigLogout ||
      window._arturOrigDoLogout ||
      window._arturOrigHandleLogout ||
      window._arturOrigSignOut;

    if (typeof hostLogout === "function") {
      try {
        hostLogout();
        if (reasonText && typeof showToast === "function") showToast(reasonText, "warning");
        return;
      } catch (e) {}
    }

    try {
      ["currentUser", "loggedInUser", "activeUser", "artur_user", "artur_session", "isLoggedIn"].forEach((k) => {
        sessionStorage.removeItem(k);
      });
    } catch (e) {}

    try {
      window.currentUser = null;
      window.loggedInUser = null;
      window.activeUser = null;
    } catch (e) {}
    const st = getCoreAppState();
    if (st) {
      delete st.currentUser;
      delete st.activeUser;
    }

    const loginEl = findLoginOverlayElement();
    if (loginEl) {
      loginEl.classList.remove("hidden");
      loginEl.style.display = "";
      if (reasonText && typeof showToast === "function") showToast(reasonText, "warning");
    } else {
      window.location.reload();
    }
  }

  function showAutoLogoutWarningModal(timeoutMinutes) {
    if (fnbState.autoLogoutWarnActive) return;
    fnbState.autoLogoutWarnActive = true;
    let remainingSec = 30;

    if (typeof openModal !== "function") {
      performControlledLogout(`Logout otomatis: tidak ada aktivitas selama ${timeoutMinutes} menit.`);
      return;
    }

    openModal(
      `
      <div class="p-6 space-y-4 text-xs text-center">
        <div class="w-14 h-14 mx-auto rounded-2xl bg-amber-500/20 text-amber-500 flex items-center justify-center text-3xl">⏳</div>
        <div>
          <h3 class="text-base font-black text-amber-500">Peringatan Logout Otomatis</h3>
          <p class="text-slate-500 dark:text-slate-300 mt-1">
            Tidak ada aktivitas selama <b>${timeoutMinutes} menit</b>.<br/>
            Akun akan keluar otomatis dalam <b id="autologout-countdown-sec" class="font-mono text-rose-500 text-sm">${remainingSec}</b> detik.
          </p>
        </div>
        <div class="flex justify-center gap-2 pt-2">
          <button type="button" onclick="window.fnbActions.performLogoutNow()" class="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold cursor-pointer">
            🚪 Logout Sekarang
          </button>
          <button type="button" onclick="window.fnbActions.stayLoggedInAfterWarning()" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black cursor-pointer">
            ✅ Tetap Masuk
          </button>
        </div>
      </div>
    `,
      "max-w-sm"
    );

    if (fnbState.autoLogoutWarnInterval) clearInterval(fnbState.autoLogoutWarnInterval);
    fnbState.autoLogoutWarnInterval = setInterval(() => {
      remainingSec -= 1;
      const el = document.getElementById("autologout-countdown-sec");
      if (el) el.textContent = String(Math.max(0, remainingSec));
      if (remainingSec <= 0) {
        clearInterval(fnbState.autoLogoutWarnInterval);
        fnbState.autoLogoutWarnInterval = null;
        performControlledLogout(`Logout otomatis: tidak ada aktivitas selama ${timeoutMinutes} menit.`);
      }
    }, 1000);
  }

  function initAutoLogoutWatcher() {
    if (!fnbState.autoLogoutListenersAttached) {
      const activityEvents = ["click", "keydown", "mousemove", "touchstart", "scroll", "wheel"];
      activityEvents.forEach((evt) => {
        window.addEventListener(evt, () => touchSessionActivity(false), { passive: true });
      });

      window.addEventListener("beforeunload", () => {
        if (!fnbState.isLoggingOutExplicitly && isUserCurrentlyLoggedIn()) {
          captureActiveUserSessionSafely(true);
        }
      });

      window.addEventListener("storage", (e) => {
        if (e.key === AUTOLOGOUT_CFG_KEY) {
          updateSidebarBadges();
          injectHeaderUtilityControls();
        }
      });

      // Deteksi klik tombol logout manual
      document.addEventListener(
        "click",
        (ev) => {
          const btn = ev.target.closest("button, a");
          if (!btn) return;
          const id = (btn.id || "").toLowerCase();
          const action = (btn.getAttribute("data-action") || "").toLowerCase();
          const onclickAttr = (btn.getAttribute("onclick") || "").toLowerCase();
          const txt = (btn.textContent || "").trim().toLowerCase();
          const isExplicitLogoutBtn =
            id.includes("logout") ||
            id.includes("signout") ||
            action === "logout" ||
            onclickAttr.includes("logout(") ||
            onclickAttr.includes("signout(") ||
            txt === "logout" ||
            txt === "log out" ||
            txt === "sign out" ||
            txt === "keluar akun";
          if (isExplicitLogoutBtn) {
            clearPersistedSessionForLogout();
          }
        },
        true
      );

      fnbState.autoLogoutListenersAttached = true;
    }

    if (fnbState.autoLogoutInterval) clearInterval(fnbState.autoLogoutInterval);
    fnbState.autoLogoutInterval = setInterval(() => {
      if (fnbState.isLoggingOutExplicitly || fnbState.autoLogoutWarnActive) return;
      if (!isUserCurrentlyLoggedIn()) return;

      const cfg = getAutoLogoutConfig();
      if (!cfg.enabled || cfg.timeoutMinutes <= 0) return;

      const snap = readSessionSnapshot();
      if (!snap || !snap.lastActivityAt) {
        captureActiveUserSessionSafely(true);
        return;
      }

      const elapsedMs = Date.now() - Number(snap.lastActivityAt);
      if (elapsedMs >= cfg.timeoutMinutes * 60000) {
        showAutoLogoutWarningModal(cfg.timeoutMinutes);
      }
    }, 5000);
  }

  function hookCoreLogoutFunctions() {
    const names = [
      ["logout", "_arturOrigLogout"],
      ["doLogout", "_arturOrigDoLogout"],
      ["handleLogout", "_arturOrigHandleLogout"],
      ["signOut", "_arturOrigSignOut"]
    ];
    names.forEach(([fnName, origKey]) => {
      if (typeof window[fnName] === "function" && !window[fnName]._fnbLogoutHooked) {
        const origFn = window[fnName];
        window[origKey] = origFn;
        const wrapped = function () {
          clearPersistedSessionForLogout();
          return origFn.apply(this, arguments);
        };
        wrapped._fnbLogoutHooked = true;
        window[fnName] = wrapped;
      }
    });
  }

  // ==========================================================================
  // 2B. ENGINE JURNAL AKUNTANSI STANDAR HYBRID (RITEL, F&B, OPNAME & VOID/WASTE)
  // ==========================================================================
  function ensureFnbAccountingCoa() {
    const st = getCoreAppState();
    if (!st) return;
    if (!Array.isArray(st.accounts)) st.accounts = [];
    if (!Array.isArray(st.journals)) st.journals = [];

    const requiredAccounts = [
      { code: "1101", name: "Kas Kasir / Laci Tunai", type: "ASSET", normalBalance: "DEBIT" },
      { code: "1102", name: "Bank / Piutang QRIS & EDC", type: "ASSET", normalBalance: "DEBIT" },
      { code: "1301", name: "Persediaan Barang Dagang (Ritel)", type: "ASSET", normalBalance: "DEBIT" },
      { code: "1302", name: "Persediaan Bahan Baku & Kemasan (F&B)", type: "ASSET", normalBalance: "DEBIT" },
      { code: "2101", name: "Utang Pajak Restoran & PPN (PB1 / PPN)", type: "LIABILITY", normalBalance: "CREDIT" },
      { code: "2102", name: "Utang Service Charge Karyawan", type: "LIABILITY", normalBalance: "CREDIT" },
      { code: "2105", name: "Utang Poin Loyalty Member", type: "LIABILITY", normalBalance: "CREDIT" },
      { code: "4101", name: "Pendapatan Penjualan Ritel", type: "REVENUE", normalBalance: "CREDIT" },
      { code: "4102", name: "Pendapatan Penjualan F&B / Cafe", type: "REVENUE", normalBalance: "CREDIT" },
      { code: "4109", name: "Potongan & Diskon Penjualan", type: "REVENUE", normalBalance: "DEBIT" },
      { code: "5101", name: "Harga Pokok Penjualan (HPP) - Ritel", type: "EXPENSE", normalBalance: "DEBIT" },
      { code: "5102", name: "Harga Pokok Penjualan (HPP) - F&B", type: "EXPENSE", normalBalance: "DEBIT" },
      { code: "5205", name: "Beban Food Waste, Spoilage & Void Dapur", type: "EXPENSE", normalBalance: "DEBIT" },
      { code: "5209", name: "Beban Operasional Kas Kecil / Shift", type: "EXPENSE", normalBalance: "DEBIT" },
      { code: "7101", name: "Pendapatan / Beban Selisih Kas", type: "EXPENSE", normalBalance: "DEBIT" }
    ];

    let added = false;
    requiredAccounts.forEach((req) => {
      const exists = st.accounts.some(
        (a) => String(a.code) === req.code || String(a.name || "").toLowerCase() === req.name.toLowerCase()
      );
      if (!exists) {
        st.accounts.push({
          id: "ACC-" + req.code,
          code: req.code,
          name: req.name,
          type: req.type,
          balance: 0
        });
        added = true;
      }
    });

    if (added) {
      persistCoreStateToCloud();
    }
  }

  function postFnbAccountingJournal(tx) {
    const st = getCoreAppState();
    if (!tx || !st || !Array.isArray(st.journals)) return;

    const journalRef = "JRN-HYB-" + (tx.id || Date.now());
    if (st.journals.some((j) => j.ref === journalRef || j.txId === tx.id)) return;

    const grandTotal = Number(tx.total || tx.grandTotal || 0);
    const taxAmount = Number(tx.tax || tx.taxAmount || 0);
    const serviceAmount = Number(tx.service || tx.serviceAmount || 0);
    const negativeLineDiscount = (tx.items || []).reduce((s, it) => {
      const p = Number(it.price || 0);
      return p < 0 ? s + Math.abs(p) * Number(it.qty || 1) : s;
    }, 0);
    const discountAmount = Number(tx.discount || tx.discountAmount || 0) + negativeLineDiscount;
    const netSales = Math.max(0, grandTotal - taxAmount - serviceAmount);

    let retailGrossSales = 0;
    let fnbGrossSales = 0;
    let retailCogs = 0;
    let fnbCogs = 0;

    (tx.items || []).forEach((it) => {
      if (Number(it.price || 0) < 0) return;
      const div = resolveProductDivision(it);
      const lineGross = Number(it.price || 0) * Number(it.qty || 1);
      const lineCost = Number(it.cost || 0) * Number(it.qty || 1);
      if (div === "FNB") {
        fnbGrossSales += lineGross;
        fnbCogs += lineCost;
      } else {
        retailGrossSales += lineGross;
        retailCogs += lineCost;
      }
    });

    const totalGrossItems = retailGrossSales + fnbGrossSales;
    const totalTargetRevenue = netSales + discountAmount;

    let retailCreditRev = 0;
    let fnbCreditRev = 0;
    if (totalGrossItems > 0) {
      retailCreditRev = Math.round((retailGrossSales / totalGrossItems) * totalTargetRevenue);
      fnbCreditRev = Math.max(0, totalTargetRevenue - retailCreditRev);
    } else {
      retailCreditRev = totalTargetRevenue;
    }

    const payMethod = String(tx.paymentMethod || "CASH").toUpperCase();
    const isCash = payMethod.includes("TUNAI") || payMethod === "CASH";

    const debitAssetCode = isCash ? "1101" : "1102";
    const debitAssetName = isCash ? "Kas Kasir / Laci Tunai" : "Bank / Piutang QRIS & EDC";

    const entries = [];

    if (grandTotal > 0) {
      entries.push({ accountCode: debitAssetCode, accountName: debitAssetName, debit: grandTotal, credit: 0 });
    }
    if (discountAmount > 0) {
      entries.push({ accountCode: "4109", accountName: "Potongan & Diskon Penjualan", debit: discountAmount, credit: 0 });
    }
    if (retailCreditRev > 0) {
      entries.push({ accountCode: "4101", accountName: "Pendapatan Penjualan Ritel", debit: 0, credit: retailCreditRev });
    }
    if (fnbCreditRev > 0) {
      entries.push({ accountCode: "4102", accountName: "Pendapatan Penjualan F&B / Cafe", debit: 0, credit: fnbCreditRev });
    }
    if (taxAmount > 0) {
      entries.push({ accountCode: "2101", accountName: "Utang Pajak Restoran & PPN (PB1 / PPN)", debit: 0, credit: taxAmount });
    }
    if (serviceAmount > 0) {
      entries.push({ accountCode: "2102", accountName: "Utang Service Charge Karyawan", debit: 0, credit: serviceAmount });
    }
    if (retailCogs > 0) {
      entries.push({ accountCode: "5101", accountName: "Harga Pokok Penjualan (HPP) - Ritel", debit: retailCogs, credit: 0 });
      entries.push({ accountCode: "1301", accountName: "Persediaan Barang Dagang (Ritel)", debit: 0, credit: retailCogs });
    }
    if (fnbCogs > 0) {
      entries.push({ accountCode: "5102", accountName: "Harga Pokok Penjualan (HPP) - F&B", debit: fnbCogs, credit: 0 });
      entries.push({ accountCode: "1302", accountName: "Persediaan Bahan Baku & Kemasan (F&B)", debit: 0, credit: fnbCogs });
    }

    if (entries.length >= 2) {
      const modeTag =
        retailCreditRev > 0 && fnbCreditRev > 0 ? "Hybrid Ritel+F&B" : fnbCreditRev > 0 ? "Divisi F&B" : "Divisi Ritel";
      st.journals.unshift({
        id: journalRef,
        ref: journalRef,
        txId: tx.id || "",
        date: tx.date || new Date().toISOString(),
        description: `Penjualan ${modeTag} (${tx.invoice || tx.id || "-"}) — ${tx.paymentMethod || "CASH"}`,
        entries
      });
      persistCoreStateToCloud();
    }
  }

  function postVoidWasteJournal({ item, tableNumber, reason }) {
    const st = getCoreAppState();
    if (!st || !item) return;
    if (!Array.isArray(st.journals)) st.journals = [];
    if (!Array.isArray(st.wasteLogs)) st.wasteLogs = [];

    const prod = (st.products || []).find((p) => String(p.id) === String(item.productId || item.id));
    const unitCost = Number(item.cost || prod?.cost || 0);
    const qty = Math.max(1, Number(item.qty || 1));
    const amount = unitCost * qty;
    const isFnb = resolveProductDivision(item) === "FNB";
    const nowIso = new Date().toISOString();
    const refId = `JRN-WST-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;

    const wasteEntry = {
      id: `WST-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`,
      ref: refId,
      date: nowIso,
      itemName: item.name || "Item",
      productId: item.productId || item.id || "",
      qty,
      unitCost,
      totalCost: amount,
      division: isFnb ? "FNB" : "RETAIL",
      tableNumber: tableNumber || "-",
      reason: reason || "Void Dapur (Sudah Dimasak)"
    };
    st.wasteLogs.unshift(wasteEntry);
    syncWasteLogToCloud(wasteEntry);

    if (amount > 0) {
      const invCode = isFnb ? "1302" : "1301";
      const invName = isFnb ? "Persediaan Bahan Baku & Kemasan (F&B)" : "Persediaan Barang Dagang (Ritel)";
      st.journals.unshift({
        id: refId,
        ref: refId,
        date: nowIso,
        description: `Void / Food Waste Dapur: ${item.name} x${qty} (Meja ${tableNumber || "-"})`,
        entries: [
          { accountCode: "5205", accountName: "Beban Food Waste, Spoilage & Void Dapur", debit: amount, credit: 0 },
          { accountCode: invCode, accountName: invName, debit: 0, credit: amount }
        ]
      });
    }
    persistCoreStateToCloud();
  }

  function postStockOpnameAdjustmentJournal({ product, diffQty, division }) {
    const st = getCoreAppState();
    if (!st || !Array.isArray(st.journals) || !product || !diffQty || diffQty === 0) return;

    const unitCost = Number(product.cost || 0);
    const amount = Math.abs(diffQty) * unitCost;
    if (amount <= 0) return;

    const isFnb = String(division || resolveProductDivision(product)).toUpperCase() === "FNB";
    const invCode = isFnb ? "1302" : "1301";
    const invName = isFnb ? "Persediaan Bahan Baku & Kemasan (F&B)" : "Persediaan Barang Dagang (Ritel)";
    const expCode = isFnb ? "5205" : "5101";
    const expName = isFnb ? "Beban Food Waste, Spoilage & Void Dapur" : "Harga Pokok Penjualan (HPP) - Ritel";
    const refId = `JRN-OPN-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;

    const entries =
      diffQty < 0
        ? [
            { accountCode: expCode, accountName: expName, debit: amount, credit: 0 },
            { accountCode: invCode, accountName: invName, debit: 0, credit: amount }
          ]
        : [
            { accountCode: invCode, accountName: invName, debit: amount, credit: 0 },
            { accountCode: expCode, accountName: expName, debit: 0, credit: amount }
          ];

    st.journals.unshift({
      id: refId,
      ref: refId,
      date: new Date().toISOString(),
      description: `Penyesuaian Stock Opname: ${product.name} (${diffQty > 0 ? "+" : ""}${diffQty})`,
      entries
    });
    persistCoreStateToCloud();
  }

  // ==========================================================================
  // 3. SISTEM NOTIFIKASI SUARA LONCENG & BANNER ALERT VISUAL
  // ==========================================================================
  function setupAudioAutoUnlock() {
    const unlock = () => {
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return;
        if (!fnbState.audioCtx) {
          fnbState.audioCtx = new AudioContextClass();
        }
        if (fnbState.audioCtx.state === "suspended") {
          fnbState.audioCtx.resume();
        }
        fnbState.audioUnlocked = true;
      } catch (e) {}
    };
    window.addEventListener("click", unlock, { once: false, passive: true });
    window.addEventListener("touchstart", unlock, { once: false, passive: true });
  }

  function playFnbNotificationBell(type = "ORDER") {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      if (!fnbState.audioCtx) fnbState.audioCtx = new AudioContextClass();
      const ctx = fnbState.audioCtx;
      if (ctx.state === "suspended") ctx.resume();

      const now = ctx.currentTime;
      const notes = type === "CALL" ? [880, 660, 880, 1046.5] : [587.33, 783.99, 1046.5];

      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.18);

        gain.gain.setValueAtTime(0.001, now + idx * 0.18);
        gain.gain.exponentialRampToValueAtTime(0.32, now + idx * 0.18 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.18 + 0.36);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.18);
        osc.stop(now + idx * 0.18 + 0.38);
      });
    } catch (e) {}
  }

  function showFnbFloatingAlertBanner({ type, title, subtitle, tableNumber, billId }) {
    let banner = document.getElementById("fnb-floating-alert-banner");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "fnb-floating-alert-banner";
      banner.className = "fixed top-3 left-1/2 -translate-x-1/2 z-[9999] w-[94%] max-w-xl shadow-2xl transition-all";
      document.body.appendChild(banner);
    }

    const isCall = type === "CALL";
    banner.innerHTML = `
      <div class="rounded-2xl p-4 border-2 ${
        isCall
          ? "bg-rose-950/95 border-rose-400 text-white"
          : "bg-amber-950/95 border-amber-400 text-white"
      } backdrop-blur-md flex flex-wrap items-center justify-between gap-3 animate-bounce">
        <div class="flex items-center gap-3">
          <div class="w-11 h-11 rounded-xl ${
            isCall ? "bg-rose-500 text-white" : "bg-amber-400 text-navy-950"
          } flex items-center justify-center text-2xl shrink-0">
            ${isCall ? "🔔" : "📱"}
          </div>
          <div>
            <div class="text-xs font-black tracking-wide uppercase">${escapeHtml(title)}</div>
            <div class="text-[11px] text-slate-200 mt-0.5">${escapeHtml(subtitle)}</div>
          </div>
        </div>
        <div class="flex items-center gap-2 ml-auto">
          <button type="button" onclick="window.fnbActions.acknowledgeAlertAndOpenTable('${escapeHtml(
            tableNumber || ""
          )}', '${escapeHtml(billId || "")}')" class="px-3.5 py-2 rounded-xl ${
      isCall ? "bg-rose-500 hover:bg-rose-400 text-white" : "bg-amber-400 hover:bg-amber-300 text-navy-950"
    } text-xs font-black shadow cursor-pointer">
            Tanggapi Meja
          </button>
          <button type="button" onclick="document.getElementById('fnb-floating-alert-banner')?.remove()" class="px-2.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold cursor-pointer">
            Tutup
          </button>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 4. CLOUD SYNC & REALTIME SUBSCRIPTION (SUPABASE)
  // ==========================================================================
  function seedDefaultTablesIfEmpty() {
    if (fnbState.tables.length > 0) return;
    const tenant = getFnbTenantId();
    const now = new Date().toISOString();
    const defaults = [
      { id: `${tenant}-TBL-01`, tenant_id: tenant, table_number: "01", area_name: "Indoor AC", capacity: 4, status: "KOSONG", active_bill_id: null, updated_at: now },
      { id: `${tenant}-TBL-02`, tenant_id: tenant, table_number: "02", area_name: "Indoor AC", capacity: 4, status: "KOSONG", active_bill_id: null, updated_at: now },
      { id: `${tenant}-TBL-03`, tenant_id: tenant, table_number: "03", area_name: "Indoor AC", capacity: 2, status: "KOSONG", active_bill_id: null, updated_at: now },
      { id: `${tenant}-TBL-04`, tenant_id: tenant, table_number: "04", area_name: "Outdoor / Teras", capacity: 4, status: "KOSONG", active_bill_id: null, updated_at: now },
      { id: `${tenant}-TBL-05`, tenant_id: tenant, table_number: "05", area_name: "Outdoor / Teras", capacity: 6, status: "KOSONG", active_bill_id: null, updated_at: now },
      { id: `${tenant}-TBL-06`, tenant_id: tenant, table_number: "06", area_name: "VIP / Sofa", capacity: 8, status: "KOSONG", active_bill_id: null, updated_at: now }
    ];
    fnbState.tables = defaults;
    saveFnbLocalCache();
    syncTablesToCloud(defaults);
  }

  async function pullFnbFromCloud(explicitTenant) {
    const sb = getSupaClient();
    if (!sb) return;
    const rawTenant = String(explicitTenant || getFnbTenantId()).trim().toUpperCase().replace(/^TENANT_/, "");
    if (!rawTenant || rawTenant === "DEFAULT_TENANT") return;

    try {
      const [tblRes, billRes, kdsRes] = await Promise.all([
        sb.from("artur_tables").select("*").eq("tenant_id", rawTenant).order("table_number", { ascending: true }),
        sb.from("artur_open_bills").select("*").eq("tenant_id", rawTenant).eq("status", "OPEN"),
        sb
          .from("artur_kds_orders")
          .select("*")
          .eq("tenant_id", rawTenant)
          .in("status", ["ANTRI", "DIMASAK", "SIAP"])
          .order("created_at", { ascending: true })
      ]);

      if (Array.isArray(tblRes.data) && tblRes.data.length > 0) {
        const mergedTables = [];
        const nowMsTbl = Date.now();
        tblRes.data.forEach((cloudTbl) => {
          const normalizedTbl = { ...cloudTbl, tenant_id: rawTenant };
          const tblNumKey = String(normalizedTbl.table_number || "").trim().toUpperCase();
          const clearedAt = tblNumKey ? fnbState.recentlyClearedTableNumbers.get(tblNumKey) : null;
          if (clearedAt && nowMsTbl - clearedAt < 15000) {
            normalizedTbl.status = "KOSONG";
            normalizedTbl.active_bill_id = null;
            normalizedTbl.merged_into_table_id = null;
          }

          const localMatch = fnbState.tables.find(
            (t) =>
              t.id === cloudTbl.id ||
              String(t.table_number || "").trim().toUpperCase() === tblNumKey
          );

          if (
            normalizedTbl.status === "MENUNGGU_BILL" &&
            (!localMatch || localMatch.status !== "MENUNGGU_BILL") &&
            !fnbState.alertedCallTableIds.has(normalizedTbl.id + "_" + normalizedTbl.updated_at)
          ) {
            fnbState.alertedCallTableIds.add(normalizedTbl.id + "_" + normalizedTbl.updated_at);
            playFnbNotificationBell("CALL");
            showFnbFloatingAlertBanner({
              type: "CALL",
              title: `🔔 PANGGILAN PELAYAN / MINTA BILL — MEJA ${normalizedTbl.table_number}`,
              subtitle: `Area ${normalizedTbl.area_name || "Utama"} meminta bantuan pelayan atau tagihan bill.`,
              tableNumber: normalizedTbl.table_number,
              billId: normalizedTbl.active_bill_id || ""
            });
          }

          mergedTables.push(localMatch ? { ...localMatch, ...normalizedTbl } : normalizedTbl);
        });
        fnbState.tables = mergedTables;
      }

      if (Array.isArray(billRes.data)) {
        const cloudOpenMap = new Map();
        const nowMs = Date.now();

        billRes.data.forEach((cloudBill) => {
          const paidAt = fnbState.recentlyPaidBillIds.get(cloudBill.id);
          if (paidAt && nowMs - paidAt < 15000) return;

          const normalizedBill = { ...cloudBill, tenant_id: rawTenant };
          cloudOpenMap.set(normalizedBill.id, normalizedBill);

          if (
            normalizedBill.has_unread_qr_order &&
            !fnbState.alertedQrOrderIds.has(normalizedBill.id + "_" + normalizedBill.updated_at)
          ) {
            fnbState.alertedQrOrderIds.add(normalizedBill.id + "_" + normalizedBill.updated_at);
            playFnbNotificationBell("ORDER");
            const itemCount = (normalizedBill.items_json || []).reduce((s, x) => s + Number(x.qty || 1), 0);
            showFnbFloatingAlertBanner({
              type: "ORDER",
              title: `📱 PESANAN SELF-ORDER QR BARU — MEJA ${normalizedBill.table_number}`,
              subtitle: `Tamu: ${normalizedBill.customer_name || "Tamu QR"} (${itemCount} item) telah dikirim ke dapur.`,
              tableNumber: normalizedBill.table_number,
              billId: normalizedBill.id
            });
          }

          const matchedTbl = fnbState.tables.find(
            (t) =>
              t.id === normalizedBill.table_id ||
              String(t.table_number || "").trim().toUpperCase() ===
                String(normalizedBill.table_number || "").trim().toUpperCase()
          );
          if (matchedTbl && (matchedTbl.status === "KOSONG" || matchedTbl.status === "BOOKED")) {
            matchedTbl.status = "TERISI";
            matchedTbl.active_bill_id = normalizedBill.id;
            matchedTbl.reservation_json = null;
          }

          if (
            normalizedBill.source === "QR_SELF_ORDER" &&
            normalizedBill.bom_deducted === false &&
            !fnbState.processedBomBillIds.has(normalizedBill.id)
          ) {
            fnbState.processedBomBillIds.add(normalizedBill.id);
            const bomRes = deductBomIngredientsForItems(
              normalizedBill.items_json || [],
              `QR Meja ${normalizedBill.table_number}`
            );
            normalizedBill.bom_deducted = true;
            if (bomRes.deductedCount > 0) {
              syncProductsCatalogToCloud();
            }
            safePromise(
              sb.from("artur_open_bills").update({ bom_deducted: true }).eq("id", normalizedBill.id)
            );
          }
        });

        const recentLocalOnly = fnbState.openBills.filter((b) => {
          if (b.status !== "OPEN" || cloudOpenMap.has(b.id)) return false;
          const ageMs = nowMs - new Date(b.updated_at || b.opened_at || 0).getTime();
          return ageMs < 10000;
        });

        fnbState.openBills = [...Array.from(cloudOpenMap.values()), ...recentLocalOnly];

        const activeBillIds = new Set(fnbState.openBills.filter((b) => b.status === "OPEN").map((b) => b.id));
        const activeBillTableNums = new Set(
          fnbState.openBills
            .filter((b) => b.status === "OPEN")
            .map((b) => String(b.table_number || "").trim().toUpperCase())
            .filter(Boolean)
        );
        fnbState.tables.forEach((t) => {
          const tNum = String(t.table_number || "").trim().toUpperCase();
          const hasActiveBillById = t.active_bill_id && activeBillIds.has(t.active_bill_id);
          const hasActiveBillByNum = tNum && activeBillTableNums.has(tNum);
          if (t.status === "TERISI" && !hasActiveBillById && !hasActiveBillByNum) {
            t.status = "KOSONG";
            t.active_bill_id = null;
            t.merged_into_table_id = null;
          } else if (t.status !== "KOSONG" && t.status !== "BOOKED" && t.active_bill_id && !hasActiveBillById) {
            t.status = "KOSONG";
            t.active_bill_id = null;
            t.merged_into_table_id = null;
          }
        });
      }

      if (Array.isArray(kdsRes.data)) {
        const cloudKdsMap = new Map();
        kdsRes.data.forEach((cloudKds) => {
          cloudKdsMap.set(cloudKds.id, { ...cloudKds, tenant_id: rawTenant });
        });
        const nowMs = Date.now();
        const recentLocalKds = fnbState.kdsOrders.filter((k) => {
          if (cloudKdsMap.has(k.id)) return false;
          const ageMs = nowMs - new Date(k.created_at || 0).getTime();
          return ageMs < 10000;
        });
        fnbState.kdsOrders = [...Array.from(cloudKdsMap.values()), ...recentLocalKds];
      }

      saveFnbLocalCache();
      updateSidebarBadges();
      const tab = getActiveTabName();
      if (fnbState.isAddonViewActive && (tab === "fnb_tables" || tab === "fnb_kds")) {
        rerenderPosScreen();
      }
    } catch (e) {}
  }

  async function syncTablesToCloud(tablesList) {
    const sb = getSupaClient();
    if (!sb || !Array.isArray(tablesList) || !tablesList.length) return;
    const cleanTenant = getFnbTenantId();
    const payload = tablesList.map((t) => ({ ...t, tenant_id: cleanTenant }));
    try {
      await sb.from("artur_tables").upsert(payload, { onConflict: "id" });
    } catch (e) {}
  }

  async function syncFnbToCloud(billObj, kdsObj) {
    const sb = getSupaClient();
    if (!sb) return;
    const cleanTenant = getFnbTenantId();
    try {
      if (fnbState.tables.length > 0) {
        const tablesPayload = fnbState.tables.map((t) => ({ ...t, tenant_id: cleanTenant }));
        await sb.from("artur_tables").upsert(tablesPayload, { onConflict: "id" });
      }
      if (billObj) {
        await sb.from("artur_open_bills").upsert({ ...billObj, tenant_id: cleanTenant }, { onConflict: "id" });
      }
      if (kdsObj) {
        await sb.from("artur_kds_orders").upsert({ ...kdsObj, tenant_id: cleanTenant }, { onConflict: "id" });
      }
    } catch (e) {}
  }

  function setupFnbSupabaseRealtime() {
    const sb = getSupaClient();
    if (!sb) return;
    const tenantId = getFnbTenantId();
    if (fnbState.realtimeChannel && fnbState.subscribedTenantId === tenantId) return;

    if (fnbState.realtimeChannel) {
      try {
        sb.removeChannel(fnbState.realtimeChannel);
      } catch (e) {}
      fnbState.realtimeChannel = null;
    }

    fnbState.subscribedTenantId = tenantId;
    try {
      fnbState.realtimeChannel = sb
        .channel("artur-fnb-rt-" + tenantId)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "artur_tables", filter: `tenant_id=eq.${tenantId}` },
          () => pullFnbFromCloud(tenantId)
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "artur_open_bills", filter: `tenant_id=eq.${tenantId}` },
          () => pullFnbFromCloud(tenantId)
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "artur_kds_orders", filter: `tenant_id=eq.${tenantId}` },
          () => pullFnbFromCloud(tenantId)
        )
        .subscribe();
    } catch (e) {}
  }

  // ==========================================================================
  // 5. CRM LOYALTY, VOUCHER, BUNDLING, STOCK OPNAME & ABSENSI STORE
  // ==========================================================================
  function ensureCrmLoyaltyStore() {
    const st = getCoreAppState();
    if (!st) return;
    if (!Array.isArray(st.members)) st.members = [];
    if (!Array.isArray(st.vouchers)) st.vouchers = [];
    if (!Array.isArray(st.comboBundles)) st.comboBundles = [];
    if (!Array.isArray(st.attendanceLogs)) st.attendanceLogs = [];
    if (!Array.isArray(st.stockOpnameLogs)) st.stockOpnameLogs = [];
    if (!Array.isArray(st.cashShifts)) st.cashShifts = [];
    if (!Array.isArray(st.rawMaterials)) st.rawMaterials = [];
    if (!Array.isArray(st.wasteLogs)) st.wasteLogs = [];
    if (!Array.isArray(st.reservations)) st.reservations = [];
    if (!st.loyaltyConfig) {
      st.loyaltyConfig = {
        earnRupiahPerPoint: 10000,
        redeemPointValueRupiah: 500,
        minRedeemPoints: 10
      };
    }
    st.vouchers.forEach((v) => {
      if (!v.discountType) v.discountType = "FIXED";
      if (v.discountValue === undefined) v.discountValue = Number(v.discountAmount || 0);
      if (v.maxDiscount === undefined) v.maxDiscount = 0;
      if (v.minPurchase === undefined) v.minPurchase = 0;
      if (v.quota === undefined) v.quota = 1;
      if (v.usedCount === undefined) v.usedCount = v.used ? Number(v.quota || 1) : 0;
    });
  }

  // ==========================================================================
  // 5A. SINKRONISASI KATALOG PRODUK -> SUPABASE (artur_products) UNTUK QR
  // ==========================================================================
  async function syncProductsCatalogToCloud(explicitProducts) {
    const sb = getSupaClient();
    const st = getCoreAppState();
    const cleanTenant = getFnbTenantId();
    if (!sb || !st || !cleanTenant || cleanTenant === "DEFAULT_TENANT") {
      return { ok: false, reason: "Koneksi Supabase atau lisensi belum siap." };
    }
    if (fnbState.catalogSyncInFlight) {
      fnbState.catalogSyncDirty = true;
      return { ok: false, reason: "Sinkronisasi sedang berjalan." };
    }

    const list = Array.isArray(explicitProducts) ? explicitProducts : st.products || [];
    if (!list.length) return { ok: true, count: 0 };

    fnbState.catalogSyncInFlight = true;
    const nowIso = new Date().toISOString();

    try {
      const payload = list.map((p) => ({
        id: `${cleanTenant}-${String(p.id)}`,
        tenant_id: cleanTenant,
        product_id: String(p.id),
        name: String(p.name || "Menu"),
        category: String(p.category || "Umum"),
        price: Number(p.price || 0),
        cost: Number(p.cost || 0),
        stock: Number(p.stock || 0),
        sku: String(p.sku || ""),
        barcode: String(p.barcode || ""),
        image_url: String(p.imageUrl || ""),
        description: String(p.description || ""),
        item_division: resolveProductDivision(p),
        kds_station: String(p.kdsStation || "KITCHEN").toUpperCase(),
        is_best_seller: Boolean(p.isBestSeller),
        modifiers_json: Array.isArray(p.modifiers) ? p.modifiers : [],
        bom_json: Array.isArray(p.bom) ? p.bom : [],
        is_active: p.isActive !== false,
        updated_at: nowIso
      }));

      for (let i = 0; i < payload.length; i += 100) {
        const chunk = payload.slice(i, i + 100);
        const { error } = await sb.from("artur_products").upsert(chunk, { onConflict: "id" });
        if (error) {
          throw error;
        }
      }

      fnbState.lastCatalogSyncAt = Date.now();
      return { ok: true, count: payload.length };
    } catch (e) {
      return { ok: false, reason: e?.message || "Tabel artur_products belum dibuat di Supabase." };
    } finally {
      fnbState.catalogSyncInFlight = false;
      if (fnbState.catalogSyncDirty) {
        fnbState.catalogSyncDirty = false;
        setTimeout(() => syncProductsCatalogToCloud(), 800);
      }
    }
  }

  async function syncCashShiftToCloud(shiftObj) {
    const sb = getSupaClient();
    const cleanTenant = getFnbTenantId();
    if (!sb || !shiftObj || !cleanTenant || cleanTenant === "DEFAULT_TENANT") return;
    try {
      await sb.from("artur_cash_shifts").upsert(
        {
          id: shiftObj.id,
          tenant_id: cleanTenant,
          cashier_name: shiftObj.cashierName || "Kasir",
          status: shiftObj.status || "OPEN",
          opening_cash: Number(shiftObj.openingCash || 0),
          expected_cash: Number(shiftObj.expectedCash || 0),
          actual_cash: shiftObj.actualCash !== null && shiftObj.actualCash !== undefined ? Number(shiftObj.actualCash) : null,
          variance: Number(shiftObj.variance || 0),
          movements_json: Array.isArray(shiftObj.movements) ? shiftObj.movements : [],
          notes: shiftObj.notes || "",
          opened_at: shiftObj.openedAt,
          closed_at: shiftObj.closedAt || null,
          updated_at: new Date().toISOString()
        },
        { onConflict: "id" }
      );
    } catch (e) {}
  }

  async function syncRawMaterialsToCloud(materialsList) {
    const sb = getSupaClient();
    const cleanTenant = getFnbTenantId();
    if (!sb || !Array.isArray(materialsList) || !materialsList.length || !cleanTenant || cleanTenant === "DEFAULT_TENANT") return;
    try {
      const payload = materialsList.map((m) => ({
        id: `${cleanTenant}-${String(m.id)}`,
        tenant_id: cleanTenant,
        material_id: String(m.id),
        name: String(m.name || "Bahan"),
        unit: String(m.unit || "gram"),
        stock: Number(m.stock || 0),
        min_stock: Number(m.minStock || 0),
        cost_per_unit: Number(m.costPerUnit || 0),
        updated_at: new Date().toISOString()
      }));
      await sb.from("artur_raw_materials").upsert(payload, { onConflict: "id" });
    } catch (e) {}
  }

  async function syncWasteLogToCloud(wasteEntry) {
    const sb = getSupaClient();
    const cleanTenant = getFnbTenantId();
    if (!sb || !wasteEntry || !cleanTenant || cleanTenant === "DEFAULT_TENANT") return;
    try {
      await sb.from("artur_waste_logs").upsert(
        {
          id: wasteEntry.id,
          tenant_id: cleanTenant,
          ref_code: wasteEntry.ref || "",
          item_name: wasteEntry.itemName || "",
          product_id: String(wasteEntry.productId || ""),
          qty: Number(wasteEntry.qty || 1),
          unit_cost: Number(wasteEntry.unitCost || 0),
          total_cost: Number(wasteEntry.totalCost || 0),
          division: wasteEntry.division || "FNB",
          table_number: String(wasteEntry.tableNumber || "-"),
          reason: wasteEntry.reason || "",
          created_at: wasteEntry.date || new Date().toISOString()
        },
        { onConflict: "id" }
      );
    } catch (e) {}
  }

  // ==========================================================================
  // 5B. ENGINE AUTO-DEDUCT BAHAN BAKU (RESEP BOM) & LOW STOCK ALERT
  // ==========================================================================
  function getLowStockMaterials() {
    const st = getCoreAppState();
    const rawMats = Array.isArray(st?.rawMaterials) ? st.rawMaterials : [];
    return rawMats.filter((m) => Number(m.minStock || 0) > 0 && Number(m.stock || 0) <= Number(m.minStock || 0));
  }

  function findRawMaterialByRef(st, refIdOrName) {
    if (!st) return null;
    const rawList = Array.isArray(st.rawMaterials) ? st.rawMaterials : [];
    const target = String(refIdOrName || "").trim();
    if (!target) return null;
    return (
      rawList.find((m) => String(m.id) === target) ||
      rawList.find((m) => String(m.name || "").trim().toLowerCase() === target.toLowerCase()) ||
      null
    );
  }

  function deductBomIngredientsForItems(items, sourceLabel = "POS") {
    const st = getCoreAppState();
    if (!st || !Array.isArray(items) || !items.length) return { deductedCount: 0, lowStockItems: [] };
    if (!Array.isArray(st.rawMaterials)) st.rawMaterials = [];
    const products = st.products || [];
    const touchedMaterials = [];
    let deductedCount = 0;

    items.forEach((it) => {
      if (!it || it.bomDeducted || Number(it.price || 0) < 0 || it.isBillDiscountLine || it.isVoucherLine) return;
      const prod = products.find((p) => String(p.id) === String(it.productId || it.id));
      const bomList = Array.isArray(it.bom) && it.bom.length ? it.bom : Array.isArray(prod?.bom) ? prod.bom : [];
      if (!bomList.length) return;

      const orderQty = Math.max(1, Number(it.qty || 1));
      bomList.forEach((line) => {
        const perUnitQty = Number(line.qty ?? line.amount ?? 0);
        if (perUnitQty <= 0) return;
        const totalDeduct = perUnitQty * orderQty;
        const mat = findRawMaterialByRef(st, line.materialId || line.ingredientId || line.id || line.name);
        if (mat) {
          mat.stock = Math.max(0, Math.round((Number(mat.stock || 0) - totalDeduct) * 1000) / 1000);
          touchedMaterials.push(mat);
          deductedCount += 1;
        } else {
          const refProd = products.find((p) => String(p.id) === String(line.materialId || line.productId || line.id));
          if (refProd) {
            refProd.stock = Math.max(0, Math.round((Number(refProd.stock || 0) - totalDeduct) * 1000) / 1000);
            deductedCount += 1;
          }
        }
      });
    });

    const lowStockItems = getLowStockMaterials();
    if (deductedCount > 0) {
      persistCoreStateToCloud();
      if (touchedMaterials.length > 0) {
        const uniqueMats = Array.from(new Map(touchedMaterials.map((m) => [m.id, m])).values());
        syncRawMaterialsToCloud(uniqueMats);
      }
      if (lowStockItems.length > 0) {
        const names = lowStockItems
          .slice(0, 3)
          .map((m) => `${m.name} (${m.stock} ${m.unit || ""})`)
          .join(", ");
        if (typeof showToast === "function") {
          showToast(`⚠️ Stok Menipis (${sourceLabel}): ${names}`, "warning");
        }
        showLowStockFloatingBanner(lowStockItems);
      }
    }

    return { deductedCount, lowStockItems };
  }

  function restoreBomIngredientsForItem(item) {
    const st = getCoreAppState();
    if (!st || !item || !item.bomDeducted) return;
    const products = st.products || [];
    const prod = products.find((p) => String(p.id) === String(item.productId || item.id));
    const bomList = Array.isArray(item.bom) && item.bom.length ? item.bom : Array.isArray(prod?.bom) ? prod.bom : [];
    if (!bomList.length) return;

    const orderQty = Math.max(1, Number(item.qty || 1));
    const touched = [];
    bomList.forEach((line) => {
      const perUnitQty = Number(line.qty ?? line.amount ?? 0);
      if (perUnitQty <= 0) return;
      const mat = findRawMaterialByRef(st, line.materialId || line.ingredientId || line.id || line.name);
      if (mat) {
        mat.stock = Math.round((Number(mat.stock || 0) + perUnitQty * orderQty) * 1000) / 1000;
        touched.push(mat);
      }
    });
    if (touched.length > 0) {
      persistCoreStateToCloud();
      syncRawMaterialsToCloud(touched);
    }
  }

  function showLowStockFloatingBanner(lowStockItems) {
    if (!lowStockItems || !lowStockItems.length) return;
    let banner = document.getElementById("fnb-low-stock-banner");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "fnb-low-stock-banner";
      banner.className = "fixed bottom-4 right-4 z-[9990] w-[92%] max-w-sm shadow-2xl";
      document.body.appendChild(banner);
    }
    banner.innerHTML = `
      <div class="rounded-2xl p-3.5 border-2 border-rose-500/80 bg-rose-950/95 text-white backdrop-blur-md space-y-2 text-xs">
        <div class="flex items-center justify-between gap-2">
          <div class="font-black text-rose-300">⚠️ ${lowStockItems.length} Bahan Baku Menipis!</div>
          <button type="button" onclick="document.getElementById('fnb-low-stock-banner')?.remove()" class="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-bold cursor-pointer">✕</button>
        </div>
        <div class="text-[11px] text-slate-200 line-clamp-2">
          ${lowStockItems
            .slice(0, 3)
            .map((m) => `${escapeHtml(m.name)} (sisa ${m.stock} ${escapeHtml(m.unit || "")})`)
            .join(" • ")}
        </div>
        <div class="flex justify-end gap-2">
          <button type="button" onclick="document.getElementById('fnb-low-stock-banner')?.remove(); window.fnbActions.showLowStockAlertsModal();" class="px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-black text-[11px] cursor-pointer">
            Lihat Daftar
          </button>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 5C. HELPER VOUCHER LANJUTAN, PRE-BILL, SHIFT KASIR & LOYALTY
  // ==========================================================================
  function getVoucherQuota(v) {
    const q = Number(v?.quota ?? 1);
    return q > 0 ? q : 1;
  }

  function getVoucherUsedCount(v) {
    if (v?.usedCount !== undefined && v?.usedCount !== null) return Math.max(0, Number(v.usedCount));
    return v?.used ? getVoucherQuota(v) : 0;
  }

  function isVoucherExhausted(v) {
    return getVoucherUsedCount(v) >= getVoucherQuota(v);
  }

  function computeVoucherDiscount(v, subtotal) {
    const gross = Math.max(0, Number(subtotal || 0));
    if (!v || gross <= 0) return 0;
    const type = String(v.discountType || "FIXED").toUpperCase();
    const val = Math.max(0, Number(v.discountValue ?? v.discountAmount ?? 0));
    if (type === "PERCENT") {
      let disc = Math.round((gross * Math.min(100, val)) / 100);
      const cap = Number(v.maxDiscount || 0);
      if (cap > 0) disc = Math.min(disc, cap);
      return Math.min(gross, disc);
    }
    return Math.min(gross, val);
  }

  function computeBillTotals(bill, options = {}) {
    const items = Array.isArray(bill?.items_json) ? bill.items_json : [];
    let grossItems = 0;
    let totalItemDiscount = 0;

    const lineDetails = items.map((it) => {
      const qty = Math.max(1, Number(it.qty || 1));
      const unitPrice = Number(it.price || 0);
      const gross = Math.max(0, unitPrice) * qty;
      const dType = String(it.discountType || "NONE").toUpperCase();
      const dVal = Math.max(0, Number(it.discountValue || 0));
      let dRp = 0;
      if (dType === "PERCENT") dRp = Math.round((gross * Math.min(100, dVal)) / 100);
      else if (dType === "FIXED") dRp = Math.min(gross, dVal);
      const net = Math.max(0, gross - dRp);
      grossItems += gross;
      totalItemDiscount += dRp;
      return { item: it, qty, unitPrice, gross, discountType: dType, discountValue: dVal, discountRp: dRp, net };
    });

    const subtotalAfterItemDisc = Math.max(0, grossItems - totalItemDiscount);
    const bType = String(options.discountType ?? bill?.discount_type ?? "NONE").toUpperCase();
    const bVal = Math.max(0, Number(options.discountValue ?? bill?.discount_value ?? 0));
    let billDiscountRp = 0;
    if (bType === "PERCENT") billDiscountRp = Math.round((subtotalAfterItemDisc * Math.min(100, bVal)) / 100);
    else if (bType === "FIXED") billDiscountRp = Math.min(subtotalAfterItemDisc, bVal);

    const netSales = Math.max(0, subtotalAfterItemDisc - billDiscountRp);
    const taxPct = Math.max(0, Number(options.taxPct ?? bill?.tax_pct ?? 0));
    const servicePct = Math.max(0, Number(options.servicePct ?? bill?.service_pct ?? 0));
    const serviceRp = Math.round((netSales * servicePct) / 100);
    const taxRp = Math.round(((netSales + serviceRp) * taxPct) / 100);
    const grandTotal = netSales + serviceRp + taxRp;

    return {
      lineDetails,
      grossItems,
      totalItemDiscount,
      billDiscountType: bType,
      billDiscountValue: bVal,
      billDiscountRp,
      subtotalAfterItemDisc,
      netSales,
      servicePct,
      serviceRp,
      taxPct,
      taxRp,
      grandTotal
    };
  }

  function getActiveCashShift() {
    const st = getCoreAppState();
    return (st?.cashShifts || []).find((s) => s.status === "OPEN") || null;
  }

  function computeShiftStats(shift) {
    const st = getCoreAppState();
    if (!shift) {
      return { cashSales: 0, nonCashSales: 0, totalTxCount: 0, cashIn: 0, cashOut: 0, expectedCash: 0 };
    }
    const openMs = new Date(shift.openedAt || 0).getTime();
    const closeMs = shift.closedAt ? new Date(shift.closedAt).getTime() : Date.now() + 86400000;

    let cashSales = 0;
    let nonCashSales = 0;
    let totalTxCount = 0;

    (st?.transactions || []).forEach((tx) => {
      const tMs = new Date(tx.date || 0).getTime();
      if (tMs >= openMs && tMs <= closeMs) {
        totalTxCount += 1;
        const method = String(tx.paymentMethod || "CASH").toUpperCase();
        const amt = Number(tx.total || tx.grandTotal || 0);
        if (method.includes("TUNAI") || method === "CASH") cashSales += amt;
        else nonCashSales += amt;
      }
    });

    let cashIn = 0;
    let cashOut = 0;
    (shift.movements || []).forEach((mv) => {
      const amt = Math.max(0, Number(mv.amount || 0));
      if (mv.type === "KAS_MASUK") cashIn += amt;
      else if (mv.type === "KAS_KELUAR") cashOut += amt;
    });

    const expectedCash = Math.round(Number(shift.openingCash || 0) + cashSales + cashIn - cashOut);
    return { cashSales, nonCashSales, totalTxCount, cashIn, cashOut, expectedCash };
  }

  function processMemberLoyaltyOnCheckout(tx) {
    const st = getCoreAppState();
    if (!st || !Array.isArray(st.members)) return { memberObj: null, earnedPts: 0, usedPts: 0 };

    const memberId = fnbState.selectedMemberId || tx.memberId;
    const member = st.members.find((m) => String(m.id) === String(memberId));
    if (!member) {
      fnbState.selectedMemberId = null;
      fnbState.redeemPointsUsed = 0;
      return { memberObj: null, earnedPts: 0, usedPts: 0 };
    }

    const cfg = st.loyaltyConfig || { earnRupiahPerPoint: 10000, redeemPointValueRupiah: 500 };
    const usedPts = Math.min(Number(member.points || 0), Number(fnbState.redeemPointsUsed || 0));
    const earnedPts = Math.floor(Number(tx.total || 0) / Math.max(1000, Number(cfg.earnRupiahPerPoint || 10000)));

    member.points = Math.max(0, Number(member.points || 0) - usedPts + earnedPts);
    member.totalSpent = Number(member.totalSpent || 0) + Number(tx.total || 0);
    member.visitCount = Number(member.visitCount || 0) + 1;
    member.lastVisit = new Date().toISOString();

    fnbState.selectedMemberId = null;
    fnbState.redeemPointsUsed = 0;
    persistCoreStateToCloud();

    return { memberObj: member, earnedPts, usedPts };
  }

  // ==========================================================================
  // 6. KDS MULTI-STATION TICKET BUILDER & OPEN BILL LOGIC
  // ==========================================================================
  function createMultiStationKdsTickets({
    tenantId,
    billId,
    tableNumber,
    orderType,
    items,
    notes,
    now,
    catalogProducts
  }) {
    const products = Array.isArray(catalogProducts) ? catalogProducts : (getCoreAppState()?.products || []);
    const currentMode = catalogProducts ? "FNB" : getActiveBusinessMode();
    const groupedByStation = {};

    (items || []).forEach((it) => {
      if (!it || Number(it.price || 0) < 0 || it.isBillDiscountLine || it.isVoucherLine) return;
      if (currentMode === "HYBRID" && resolveProductDivision(it, products) === "RETAIL") {
        return;
      }
      const prod = products.find((p) => String(p.id) === String(it.productId || it.id));
      const station = String(it.station || prod?.kdsStation || "KITCHEN").toUpperCase();
      if (!groupedByStation[station]) groupedByStation[station] = [];
      groupedByStation[station].push({ ...it, station });
    });

    const stations = Object.keys(groupedByStation);
    if (!stations.length) return [];

    return stations.map((station, idx) => ({
      id: `KDS-${Date.now()}-${idx}-${Math.floor(Math.random() * 900 + 100)}`,
      tenant_id: tenantId,
      bill_id: billId,
      order_number: `ORD-${String(Date.now()).slice(-4)}`,
      table_number: tableNumber || "COUNTER",
      order_type: orderType || "DINE_IN",
      station,
      status: "ANTRI",
      items_json: groupedByStation[station],
      notes: notes || "",
      target_minutes: 12,
      created_at: now,
      started_at: null,
      completed_at: null
    }));
  }

  async function finalizePaidOpenBill(billId) {
    const bill = fnbState.openBills.find((b) => b.id === billId);
    const targetTableNum = bill ? String(bill.table_number || "").trim().toUpperCase() : "";
    const now = new Date().toISOString();

    fnbState.recentlyPaidBillIds.set(billId, Date.now());
    if (targetTableNum) {
      fnbState.recentlyClearedTableNumbers.set(targetTableNum, Date.now());
    }
    if (bill) {
      bill.status = "PAID";
      bill.has_unread_qr_order = false;
      bill.updated_at = now;
    }

    const clearedTableIds = [];
    fnbState.tables.forEach((t) => {
      const matchById = t.active_bill_id && t.active_bill_id === billId;
      const matchByNum = targetTableNum && String(t.table_number || "").trim().toUpperCase() === targetTableNum;
      if (matchById || matchByNum) {
        t.status = "KOSONG";
        t.active_bill_id = null;
        t.merged_into_table_id = null;
        t.updated_at = now;
        clearedTableIds.push(t.id);
      }
    });

    if (targetTableNum) {
      fnbState.openBills.forEach((b) => {
        if (b.status === "OPEN" && String(b.table_number || "").trim().toUpperCase() === targetTableNum) {
          b.status = "PAID";
          b.has_unread_qr_order = false;
          b.updated_at = now;
          fnbState.recentlyPaidBillIds.set(b.id, Date.now());
        }
      });
    }

    fnbState.activeBillIdForPos = null;
    saveFnbLocalCache();
    updateSidebarBadges();

    const sb = getSupaClient();
    const cleanTenant = getFnbTenantId();
    try {
      if (sb) {
        if (targetTableNum && bill?.table_number) {
          await sb
            .from("artur_open_bills")
            .update({ status: "PAID", has_unread_qr_order: false, updated_at: now })
            .eq("tenant_id", cleanTenant)
            .eq("table_number", bill.table_number)
            .eq("status", "OPEN");
        } else if (bill) {
          await sb.from("artur_open_bills").upsert({ ...bill, tenant_id: cleanTenant }, { onConflict: "id" });
        }
        if (clearedTableIds.length > 0) {
          await sb
            .from("artur_tables")
            .update({ status: "KOSONG", active_bill_id: null, merged_into_table_id: null, updated_at: now })
            .eq("tenant_id", cleanTenant)
            .in("id", clearedTableIds);
        } else if (fnbState.tables.length > 0) {
          const tablesPayload = fnbState.tables.map((t) => ({ ...t, tenant_id: cleanTenant }));
          await sb.from("artur_tables").upsert(tablesPayload, { onConflict: "id" });
        }
      }
    } catch (e) {}

    rerenderPosScreen();
  }

  async function finalizePartialSplitBillPayment() {
    const ctx = fnbState.splitPartialContext;
    if (!ctx) return;
    const bill = fnbState.openBills.find((b) => b.id === ctx.billId);
    fnbState.splitPartialContext = null;

    if (bill) {
      const remaining = [];
      (bill.items_json || []).forEach((it, idx) => {
        const paidQty = Number(ctx.paidIndicesQty[idx] || 0);
        const leftQty = Number(it.qty || 1) - paidQty;
        if (leftQty > 0) {
          remaining.push({ ...it, qty: leftQty });
        }
      });
      if (remaining.length === 0) {
        await finalizePaidOpenBill(bill.id);
      } else {
        bill.items_json = remaining;
        bill.subtotal = remaining.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
        bill.grand_total = computeBillTotals(bill).grandTotal;
        bill.updated_at = new Date().toISOString();
        fnbState.activeBillIdForPos = null;
        saveFnbLocalCache();
        await syncFnbToCloud(bill, null);
        updateSidebarBadges();
        rerenderPosScreen();
      }
    }
  }

  // ==========================================================================
  // 7. INJEKSI UI KE POS (SIDEBAR, TOMBOL KERANJANG, MASTER MENU, WA RECEIPT)
  // ==========================================================================
  function injectSidebarNavigation() {
    const nav = document.getElementById("sidebar-nav");
    if (!nav || document.getElementById("nav-btn-fnb_tables")) return;

    const customTabs = [
      { id: "fnb_tables", icon: "🪑", label: "Denah Meja & Open Bill", badgeId: "badge-fnb-tables" },
      { id: "fnb_kds", icon: "👨‍🍳", label: "Kitchen Display (KDS)", badgeId: "badge-fnb-kds" },
      { id: "crm_members", icon: "👑", label: "CRM Loyalty & Poin", badgeId: "badge-crm-members" },
      { id: "fnb_vouchers", icon: "🎟️", label: "Voucher & Combo Menu", badgeId: "badge-fnb-vouchers" },
      { id: "fnb_stock_opname", icon: "📦", label: "Stock Opname Cepat HP", badgeId: "badge-fnb-opname" },
      { id: "fnb_attendance", icon: "📸", label: "Absensi Selfie Kasir", badgeId: "badge-fnb-attendance" },
      { id: "fnb_shift", icon: "💵", label: "Shift & Kas Laci", badgeId: "badge-fnb-shift" },
      { id: "fnb_analytics", icon: "📊", label: "Analitik & Waste", badgeId: "badge-fnb-analytics" }
    ];

    const firstChild = nav.children[1] || nav.firstChild;
    customTabs.forEach((tab) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = `nav-btn-${tab.id}`;
      btn.className =
        "w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl text-xs font-bold text-slate-300 hover:bg-slate-800/80 hover:text-white transition cursor-pointer";
      btn.innerHTML = `
        <span class="flex items-center gap-2.5 truncate">
          <span class="text-base">${tab.icon}</span>
          <span class="truncate">${tab.label}</span>
        </span>
        <span id="${tab.badgeId}" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-cyan-500/20 text-cyan-300">0</span>
      `;
      btn.onclick = () => switchToCustomFnbTab(tab.id);
      if (firstChild) {
        nav.insertBefore(btn, firstChild);
      } else {
        nav.appendChild(btn);
      }
    });

    if (!document.getElementById("artur-sidebar-utility-actions")) {
      const utilBox = document.createElement("div");
      utilBox.id = "artur-sidebar-utility-actions";
      utilBox.className = "mt-3 pt-3 border-t border-slate-800 space-y-1.5";
      utilBox.innerHTML = `
        <button type="button" onclick="window.fnbActions.refreshAppAndData()" class="w-full flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-800/70 hover:bg-slate-700 text-slate-200 transition cursor-pointer">
          <span class="flex items-center gap-2"><span id="sidebar-refresh-icon" class="inline-block">🔄</span><span>Refresh Data &amp; Tampilan</span></span>
        </button>
        <button type="button" onclick="window.fnbActions.openAutoLogoutSetupModal()" class="w-full flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 transition cursor-pointer">
          <span class="flex items-center gap-2"><span>⏱️</span><span>Setup Auto-Logout</span></span>
          <span id="badge-autologout-cfg" class="px-2 py-0.5 rounded-full text-[10px] font-black font-mono bg-amber-500/25 text-amber-200">${escapeHtml(getAutoLogoutBadgeText())}</span>
        </button>
        <button type="button" onclick="window.fnbActions.openDownloadAppModal()" class="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-black bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 shadow transition cursor-pointer">
          <span>📲</span><span>Unduh Sekarang (APK)</span>
        </button>
      `;
      nav.appendChild(utilBox);
    }

    if (!document.getElementById("artur-fnb-version-badge")) {
      const ver = document.createElement("div");
      ver.id = "artur-fnb-version-badge";
      ver.className = "mt-3 px-3 py-1.5 rounded-lg bg-slate-800/60 border border-slate-700/60 text-[10px] font-mono text-slate-400 text-center";
      ver.textContent = `ARTUR POS v${ARTUR_FNB_VERSION}`;
      nav.appendChild(ver);
    }

    updateSidebarBadges();
  }

  function switchToCustomFnbTab(tabId) {
    fnbState.isAddonViewActive = true;
    try {
      window.currentTab = tabId;
      if (typeof currentTab !== "undefined") currentTab = tabId;
    } catch (e) {}

    document.querySelectorAll("#sidebar-nav button").forEach((b) => {
      b.classList.remove("bg-cyanbrand-500", "text-navy-950", "font-black");
    });
    const activeBtn = document.getElementById(`nav-btn-${tabId}`);
    if (activeBtn) {
      activeBtn.classList.add("bg-cyanbrand-500", "text-navy-950", "font-black");
    }

    if (tabId === "fnb_tables") renderFnbTablesView();
    else if (tabId === "fnb_kds") renderFnbKdsView();
    else if (tabId === "crm_members") renderCrmMembersView();
    else if (tabId === "fnb_vouchers") renderVouchersAndBundlesView();
    else if (tabId === "fnb_stock_opname") renderQuickStockOpnameView();
    else if (tabId === "fnb_attendance") renderStaffAttendanceView();
    else if (tabId === "fnb_shift") renderCashShiftView();
    else if (tabId === "fnb_analytics") renderAnalyticsAndWasteView();
  }

  function updateSidebarBadges() {
    const st = getCoreAppState();
    const activeBills = fnbState.openBills.filter((b) => b.status === "OPEN").length;
    const activeKds = fnbState.kdsOrders.filter((k) => k.status !== "SELESAI").length;
    const membersCount = (st?.members || []).length;
    const voucherCount =
      (st?.vouchers || []).filter((v) => !isVoucherExhausted(v) && !isPromoExpired(v.validUntil)).length +
      (st?.comboBundles || []).filter((b) => !isPromoExpired(b.validUntil)).length;
    const opnameCount = (st?.stockOpnameLogs || []).length;
    const attCount = (st?.attendanceLogs || []).length;
    const shiftOpen = Boolean(getActiveCashShift());
    const lowStockCount = getLowStockMaterials().length;
    const wasteCount = (st?.wasteLogs || []).length;

    const setB = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };
    setB("badge-fnb-tables", activeBills);
    setB("badge-fnb-kds", activeKds);
    setB("badge-crm-members", membersCount);
    setB("badge-fnb-vouchers", voucherCount);
    setB("badge-fnb-opname", lowStockCount > 0 ? `!${lowStockCount}` : opnameCount);
    setB("badge-fnb-attendance", attCount);
    setB("badge-fnb-shift", shiftOpen ? "OPEN" : "OFF");
    setB("badge-fnb-analytics", wasteCount);

    const autoLogoutTxt = getAutoLogoutBadgeText();
    setB("badge-autologout-cfg", autoLogoutTxt);
    setB("artur-btn-autologout-label", autoLogoutTxt);
  }

  function injectPosFnbActionBar() {
    const checkoutBtn =
      document.querySelector("button[onclick*='completeCheckout']") ||
      Array.from(document.querySelectorAll("button")).find((b) => b.textContent.includes("Bayar & Cetak"));
    if (!checkoutBtn || document.getElementById("fnb-pos-cart-bar")) return;

    const bar = document.createElement("div");
    bar.id = "fnb-pos-cart-bar";
    bar.className = "grid grid-cols-2 gap-2 pt-2";

    const activeBill = fnbState.openBills.find((b) => b.id === fnbState.activeBillIdForPos);
    const activeTableLabel = activeBill ? `Meja ${activeBill.table_number}` : "Pilih / Simpan Meja";

    bar.innerHTML = `
      <button type="button" onclick="window.fnbActions.openSaveToTableModal()" class="px-3 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-600 dark:text-amber-300 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer transition">
        <span>🍽️</span>
        <span>${escapeHtml(activeTableLabel)}</span>
      </button>
      <button type="button" onclick="window.fnbActions.sendCurrentCartToKdsOnly()" class="px-3 py-2.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-700 dark:text-cyan-300 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer transition">
        <span>👨‍🍳</span>
        <span>Kirim ke Dapur / KDS</span>
      </button>
      <button type="button" onclick="window.fnbActions.openPosPointRedeemModal()" class="px-3 py-2 rounded-xl bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/40 text-purple-600 dark:text-purple-300 text-[11px] font-extrabold flex items-center justify-center gap-1.5 cursor-pointer transition">
        <span>🎁</span>
        <span>Tukar Poin Member</span>
      </button>
      <button type="button" onclick="window.fnbActions.openApplyVoucherModal()" class="px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-600 dark:text-emerald-300 text-[11px] font-extrabold flex items-center justify-center gap-1.5 cursor-pointer transition">
        <span>🎟️</span>
        <span>Voucher / Combo</span>
      </button>
    `;

    checkoutBtn.parentNode.appendChild(bar);
  }

  function injectMenuSetupButtonsToProducts() {
    const st = getCoreAppState();
    const products = st?.products || [];
    if (!products.length) return;

    const rows = document.querySelectorAll("#module-container table tbody tr");
    rows.forEach((tr, idx) => {
      if (tr.querySelector(".btn-fnb-menu-media")) return;
      const prod = products[idx];
      if (!prod) return;

      const actionCell = tr.lastElementChild;
      if (!actionCell) return;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "btn-fnb-menu-media ml-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-600 dark:text-amber-300 text-[11px] font-extrabold cursor-pointer";
      btn.textContent = "⚙️ Foto, Modifier & UoM";
      btn.onclick = () => window.fnbActions.openMenuMediaAndDivisionModal(prod.id);
      actionCell.appendChild(btn);

      const btnLabel = document.createElement("button");
      btnLabel.type = "button";
      btnLabel.className =
        "btn-fnb-barcode-label ml-1 px-2 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-600 dark:text-cyan-300 text-[11px] font-extrabold cursor-pointer";
      btnLabel.textContent = "🏷️ Label Rak";
      btnLabel.onclick = () => window.fnbActions.printProductBarcodeLabel(prod.id);
      actionCell.appendChild(btnLabel);
    });
  }

  function showWhatsAppReceiptQuickModal(tx, memberObj, earnedPts, usedPts) {
    if (!tx || typeof openModal !== "function") return;
    const st = getCoreAppState();
    const storeName = st?.config?.storeName || "Artur POS";
    const lines = [
      `*${storeName}*`,
      `No: ${tx.invoice || tx.id}`,
      `Tgl: ${new Date(tx.date || Date.now()).toLocaleString("id-ID")}`,
      `------------------------`,
      ...(tx.items || []).map((i) => `${i.name} x${i.qty} = ${formatRupiah(i.price * i.qty)}`),
      `------------------------`,
      `*TOTAL: ${formatRupiah(tx.total)}*`,
      memberObj
        ? `Member: ${memberObj.name} (+${earnedPts} Poin${usedPts ? `, Tukar -${usedPts}` : ""} | Saldo: ${memberObj.points} Poin)`
        : ""
    ]
      .filter(Boolean)
      .join("\n");

    const waUrl = `https://wa.me/${String(memberObj?.phone || "").replace(/[^0-9]/g, "")}?text=${encodeURIComponent(
      lines
    )}`;

    openModal(
      `
      <div class="p-6 space-y-4 text-xs">
        <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <h3 class="text-base font-black text-emerald-500">✅ Pembayaran Berhasil</h3>
          <button type="button" onclick="closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>
        <div class="p-3.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 space-y-1">
          <div class="flex justify-between"><span>Invoice:</span><b class="font-mono">${escapeHtml(tx.invoice || tx.id)}</b></div>
          <div class="flex justify-between"><span>Total Bayar:</span><b class="text-sm text-emerald-500">${formatRupiah(tx.total)}</b></div>
          ${
            memberObj
              ? `<div class="flex justify-between text-amber-500 font-bold"><span>Poin Loyalty (${escapeHtml(memberObj.name)}):</span><span>+${earnedPts} Poin (Sisa: ${memberObj.points})</span></div>`
              : ""
          }
        </div>
        <div class="flex justify-end gap-2">
          <a href="${waUrl}" target="_blank" rel="noopener" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold">📲 Kirim Struk WhatsApp</a>
          <button type="button" onclick="closeModal()" class="px-4 py-2.5 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Selesai</button>
        </div>
      </div>
    `,
      "max-w-md"
    );
  }

  // ==========================================================================
  // 8. HALAMAN DENAH MEJA & OPEN BILL (SPLIT, MOVE, JOIN, VOID)
  // ==========================================================================
  function renderFnbTablesView() {
    const container = document.getElementById("module-container");
    if (!container) return;

    const allTables = fnbState.tables;
    const areaSet = new Set(["Indoor AC", "Outdoor / Teras", "VIP / Sofa"]);
    allTables.forEach((t) => {
      if (t.area_name) areaSet.add(t.area_name);
    });
    const areas = ["ALL", ...Array.from(areaSet)];
    const currentFilter = fnbState.activeTableAreaFilter || "ALL";
    const tables = currentFilter === "ALL" ? allTables : allTables.filter((t) => (t.area_name || "Indoor AC") === currentFilter);
    const openBills = fnbState.openBills.filter((b) => b.status === "OPEN");

    container.innerHTML = `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">🪑 Denah Meja, Open Bill &amp; QR Self-Order</h2>
            <p class="text-xs text-slate-400">Kelola meja dine-in, Split Bill, Pindah Meja, Gabung Meja, Void/Waste, atau cetak QR menu meja.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" onclick="window.fnbActions.syncProductsCatalogNow()" class="px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-extrabold shadow cursor-pointer">
              ☁️ Sinkron Katalog QR
            </button>
            <button type="button" onclick="window.fnbActions.openAddTableModal()" class="px-3.5 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 text-xs font-extrabold shadow cursor-pointer">
              + Tambah Meja
            </button>
            <button type="button" onclick="pullFnbFromCloud()" class="px-3.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-extrabold cursor-pointer">
              🔄 Refresh Cloud
            </button>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          ${areas
            .map((area) => {
              const active = currentFilter === area;
              const label = area === "ALL" ? `Semua Area (${allTables.length})` : area;
              return `<button type="button" onclick="window.fnbActions.setTableAreaFilter('${escapeHtml(area)}')" class="px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition cursor-pointer ${
                active
                  ? "bg-cyanbrand-500 text-navy-950 shadow"
                  : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700"
              }">${escapeHtml(label)}</button>`;
            })
            .join("")}
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          ${tables
            .map((tbl) => {
              const bill = openBills.find((b) => b.id === tbl.active_bill_id || b.table_number === tbl.table_number);
              const isCalling = tbl.status === "MENUNGGU_BILL";
              const isBooked = tbl.status === "BOOKED" && !bill;
              const isOccupied = Boolean(bill) || (tbl.status !== "KOSONG" && !isBooked);
              const resv = tbl.reservation_json || null;
              const cardBorder = isCalling
                ? "border-rose-500 bg-rose-500/10 animate-pulse"
                : isOccupied
                ? "border-amber-500/60 bg-amber-500/5"
                : isBooked
                ? "border-indigo-500/70 bg-indigo-500/5"
                : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70";
              const waPhone = resv?.phone ? String(resv.phone).replace(/[^0-9]/g, "") : "";
              const waLink = waPhone ? `https://wa.me/${waPhone.startsWith("0") ? "62" + waPhone.slice(1) : waPhone}` : "";

              return `
                <div class="rounded-2xl border-2 ${cardBorder} p-4 flex flex-col justify-between gap-3 shadow-xs">
                  <div>
                    <div class="flex items-center justify-between">
                      <span class="text-lg font-black">Meja ${escapeHtml(tbl.table_number)}</span>
                      <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                        isCalling
                          ? "bg-rose-500 text-white"
                          : isOccupied
                          ? "bg-amber-500 text-navy-950"
                          : isBooked
                          ? "bg-indigo-500 text-white"
                          : "bg-emerald-500/20 text-emerald-500"
                      }">
                        ${isCalling ? "🔔 PANGGIL / BILL" : isOccupied ? "TERISI" : isBooked ? "📅 BOOKED" : "KOSONG"}
                      </span>
                    </div>
                    <div class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(tbl.area_name || "Indoor AC")} • Kapasitas ${
                tbl.capacity || 4
              } org</div>
                    ${
                      bill
                        ? `
                      <div class="mt-3 p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 text-xs space-y-1">
                        <div class="flex justify-between font-bold">
                          <span>${escapeHtml(bill.customer_name || "Tamu")}</span>
                          <span>${(bill.items_json || []).reduce((s, x) => s + Number(x.qty || 1), 0)} item</span>
                        </div>
                        <div class="text-sm font-black text-amber-500">${formatRupiah(computeBillTotals(bill).grandTotal)}</div>
                      </div>
                    `
                        : isBooked && resv
                        ? `
                      <div class="mt-3 p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-xs space-y-1">
                        <div class="font-extrabold text-indigo-400">📅 ${escapeHtml(resv.guestName || "Reservasi")} (${Number(resv.pax || 2)} tamu)</div>
                        <div class="text-[11px] font-mono text-slate-300">Jam: <b>${escapeHtml(resv.time || "-")}</b></div>
                        ${resv.note ? `<div class="text-[10px] text-slate-400 italic">${escapeHtml(resv.note)}</div>` : ""}
                        ${waLink ? `<a href="${waLink}" target="_blank" rel="noopener" class="inline-block mt-1 text-[10px] font-black text-emerald-400 hover:underline">📲 Chat WA: ${escapeHtml(resv.phone)}</a>` : ""}
                      </div>
                    `
                        : `<div class="mt-3 py-4 text-center text-[11px] text-slate-400 italic">Meja siap menerima tamu</div>`
                    }
                  </div>

                  <div class="grid grid-cols-2 gap-1.5 pt-1 text-[11px] font-extrabold">
                    ${
                      bill
                        ? `<button type="button" onclick="window.fnbActions.loadBillToPosCheckout('${bill.id}')" class="col-span-2 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer">💳 Bayar / Tambah Order</button>
                           <button type="button" onclick="window.fnbActions.openPreBillModal('${bill.id}')" class="col-span-2 py-1.5 rounded-xl bg-teal-500/20 text-teal-600 dark:text-teal-300 hover:bg-teal-500/30 cursor-pointer">🧾 Pre-Bill, Diskon &amp; Checker</button>
                           <button type="button" onclick="window.fnbActions.openSplitBillModal('${bill.id}')" class="py-1.5 rounded-xl bg-purple-500/20 text-purple-600 dark:text-purple-300 hover:bg-purple-500/30 cursor-pointer">✂️ Split</button>
                           <button type="button" onclick="window.fnbActions.openMoveTableModal('${tbl.id}')" class="py-1.5 rounded-xl bg-sky-500/20 text-sky-600 dark:text-sky-300 hover:bg-sky-500/30 cursor-pointer">⇄ Pindah</button>
                           <button type="button" onclick="window.fnbActions.openJoinTableModal('${tbl.id}')" class="py-1.5 rounded-xl bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/30 cursor-pointer">🔗 Gabung</button>
                           <button type="button" onclick="window.fnbActions.openManageBillItemsModal('${bill.id}')" class="py-1.5 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-300 hover:bg-amber-500/30 cursor-pointer">🗑️ Void Item</button>`
                        : isBooked
                        ? `<button type="button" onclick="window.fnbActions.checkInReservation('${tbl.id}')" class="col-span-2 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">✓ Check-In / Buka Bill</button>
                           <button type="button" onclick="window.fnbActions.cancelReservation('${tbl.id}')" class="col-span-2 py-1.5 rounded-xl bg-rose-500/15 text-rose-500 hover:bg-rose-500/25 cursor-pointer">✕ Batal Reservasi</button>`
                        : `<button type="button" onclick="window.fnbActions.openNewBillForTable('${tbl.id}')" class="col-span-2 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 cursor-pointer">+ Buka Bill Meja</button>
                           <button type="button" onclick="window.fnbActions.openReservationModal('${tbl.id}')" class="col-span-2 py-1.5 rounded-xl bg-indigo-500/15 text-indigo-500 dark:text-indigo-300 hover:bg-indigo-500/25 cursor-pointer">📅 Reservasi / Booking</button>`
                    }
                    <button type="button" onclick="window.fnbActions.openTableQrModal('${tbl.table_number}')" class="py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer">
                      📱 QR Menu
                    </button>
                    ${
                      isCalling
                        ? `<button type="button" onclick="window.fnbActions.clearTableCallStatus('${tbl.id}')" class="py-1.5 rounded-xl bg-rose-500 text-white cursor-pointer">✓ Selesai Panggil</button>`
                        : isOccupied
                        ? `<button type="button" onclick="window.fnbActions.forceClearTable('${tbl.id}')" class="py-1.5 rounded-xl bg-rose-500/15 text-rose-500 hover:bg-rose-500/25 cursor-pointer">Kosongkan</button>`
                        : `<button type="button" onclick="window.fnbActions.deleteTable('${tbl.id}')" class="py-1.5 rounded-xl bg-rose-500/10 text-rose-500 hover:bg-rose-500/20 cursor-pointer">Hapus</button>`
                    }
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 9. HALAMAN KITCHEN DISPLAY SYSTEM (KDS)
  // ==========================================================================
  function renderFnbKdsView() {
    const container = document.getElementById("module-container");
    if (!container) return;

    const activeOrders = fnbState.kdsOrders.filter((o) => o.status !== "SELESAI");

    container.innerHTML = `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">👨‍🍳 Kitchen &amp; Barista Display System (KDS)</h2>
            <p class="text-xs text-slate-400">Antrean pesanan olahan real-time (otomatis memisahkan barang ritel saat mode Hybrid).</p>
          </div>
          <button type="button" onclick="pullFnbFromCloud()" class="px-3.5 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 text-xs font-extrabold cursor-pointer">
            🔄 Sinkronkan Antrean KDS
          </button>
        </div>

        ${
          activeOrders.length === 0
            ? `<div class="p-12 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-400 text-sm font-bold">Belum ada antrean pesanan dapur / barista saat ini.</div>`
            : `<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                ${activeOrders
                  .map((ord) => {
                    const elapsedMin = Math.max(
                      0,
                      Math.floor((Date.now() - new Date(ord.created_at || Date.now()).getTime()) / 60000)
                    );
                    const isLate = elapsedMin >= Number(ord.target_minutes || 12);
                    return `
                      <div class="rounded-2xl border-2 ${
                        isLate
                          ? "border-rose-500 bg-rose-500/5"
                          : ord.status === "DIMASAK"
                          ? "border-amber-500 bg-amber-500/5"
                          : "border-cyan-500/50 bg-white dark:bg-slate-900"
                      } p-4 flex flex-col justify-between gap-3">
                        <div>
                          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                            <div>
                              <span class="px-2 py-0.5 rounded-md bg-navy-900 text-cyanbrand-400 text-[10px] font-black">${escapeHtml(
                                ord.station || "KITCHEN"
                              )}</span>
                              <span class="ml-1.5 font-black text-sm">Meja ${escapeHtml(ord.table_number)}</span>
                            </div>
                            <span class="text-xs font-black ${isLate ? "text-rose-500" : "text-slate-400"}">⏱ ${elapsedMin} mnt</span>
                          </div>
                          ${
                            ord.notes
                              ? `<div class="mt-2 px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[11px] font-bold">📝 ${escapeHtml(
                                  ord.notes
                                )}</div>`
                              : ""
                          }
                          <ul class="mt-3 space-y-2 text-xs">
                            ${(ord.items_json || [])
                              .map(
                                (it) => `
                                <li class="flex justify-between items-start border-b border-slate-100 dark:border-slate-800/60 pb-1.5">
                                  <div>
                                    <div class="font-extrabold">${escapeHtml(it.name)}</div>
                                    ${
                                      it.note || it.selectedModifiersText
                                        ? `<div class="text-[11px] text-amber-500">${escapeHtml(
                                            it.selectedModifiersText || it.note
                                          )}</div>`
                                        : ""
                                    }
                                  </div>
                                  <span class="px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-800 font-black">x${it.qty}</span>
                                </li>
                              `
                              )
                              .join("")}
                          </ul>
                        </div>

                        <div class="grid grid-cols-2 gap-2 pt-2 text-xs font-extrabold">
                          ${
                            ord.status === "ANTRI"
                              ? `<button type="button" onclick="window.fnbActions.updateKdsStatus('${ord.id}', 'DIMASAK')" class="col-span-2 py-2 rounded-xl bg-amber-500 text-navy-950 cursor-pointer">🔥 Mulai Proses / Masak</button>`
                              : `<button type="button" onclick="window.fnbActions.updateKdsStatus('${ord.id}', 'SELESAI')" class="col-span-2 py-2 rounded-xl bg-emerald-600 text-white cursor-pointer">✅ Selesai &amp; Sajikan</button>`
                          }
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
        }
      </div>
    `;
  }

  function startKdsLiveTimer() {
    if (fnbState.kdsTimerInterval) clearInterval(fnbState.kdsTimerInterval);
    fnbState.kdsTimerInterval = setInterval(() => {
      if (fnbState.isAddonViewActive && getActiveTabName() === "fnb_kds") {
        renderFnbKdsView();
      }
    }, 15000);
  }

  // ==========================================================================
  // 10. HALAMAN CRM LOYALTY, KONVERSI POIN & EDIT MEMBER
  // ==========================================================================
  function renderCrmMembersView() {
    const container = document.getElementById("module-container");
    if (!container) return;
    const st = getCoreAppState();
    const members = st?.members || [];
    const cfg = st?.loyaltyConfig || { earnRupiahPerPoint: 10000, redeemPointValueRupiah: 500, minRedeemPoints: 10 };

    container.innerHTML = `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">👑 CRM Member &amp; Poin Loyalty</h2>
            <p class="text-xs text-slate-400">Atur konversi poin, kelola data pelanggan setia, edit saldo poin, dan riwayat belanja.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" onclick="window.fnbActions.openAddMemberModal()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 text-xs font-extrabold shadow cursor-pointer">
              + Daftar Member Baru
            </button>
          </div>
        </div>

        <div class="p-4 rounded-2xl border border-amber-500/30 bg-amber-500/5 space-y-3 text-xs">
          <div class="font-black text-amber-500 text-sm">⚙️ Pengaturan Konversi Poin Loyalty</div>
          <div class="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div>
              <label class="block font-bold mb-1">Belanja (Rp) Dapat 1 Poin</label>
              <input id="inp-loyalty-earn-rp" type="number" value="${Number(cfg.earnRupiahPerPoint || 10000)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="block font-bold mb-1">Nilai Tukar (1 Poin = Rp)</label>
              <input id="inp-loyalty-redeem-rp" type="number" value="${Number(cfg.redeemPointValueRupiah || 500)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="block font-bold mb-1">Minimal Poin Tukar</label>
              <input id="inp-loyalty-min-pts" type="number" value="${Number(cfg.minRedeemPoints || 10)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <button type="button" onclick="window.fnbActions.saveLoyaltyConfig()" class="py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 font-black cursor-pointer">
              Simpan Konversi Poin
            </button>
          </div>
          <div class="text-[11px] text-slate-400">
            Saat ini: Setiap belanja <b>${formatRupiah(cfg.earnRupiahPerPoint || 10000)}</b> dapat <b>1 Poin</b>. Nilai tukar: <b>1 Poin = ${formatRupiah(cfg.redeemPointValueRupiah || 500)}</b>.
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
              <tr>
                <th class="p-3">Nama Pelanggan</th>
                <th class="p-3">No. WhatsApp</th>
                <th class="p-3">Tier</th>
                <th class="p-3 text-right">Saldo Poin</th>
                <th class="p-3 text-right">Total Belanja</th>
                <th class="p-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                members.length === 0
                  ? `<tr><td colspan="6" class="p-8 text-center text-slate-400">Belum ada data member terdaftar.</td></tr>`
                  : members
                      .map(
                        (m) => `
                      <tr>
                        <td class="p-3 font-extrabold">${escapeHtml(m.name)}</td>
                        <td class="p-3 font-mono">${escapeHtml(m.phone || "-")}</td>
                        <td class="p-3"><span class="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-500 font-black text-[10px]">${escapeHtml(
                          m.tier || "SILVER"
                        )}</span></td>
                        <td class="p-3 text-right font-black text-cyan-500">${Number(m.points || 0).toLocaleString("id-ID")} pts</td>
                        <td class="p-3 text-right font-bold">${formatRupiah(m.totalSpent || 0)}</td>
                        <td class="p-3 text-right">
                          <button type="button" onclick="window.fnbActions.openEditMemberModal('${escapeHtml(m.id)}')" class="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 font-extrabold cursor-pointer">✏️ Edit</button>
                        </td>
                      </tr>
                    `
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 10B. HALAMAN VOUCHER & BUNDLING PAKET (COMBO MENU)
  // ==========================================================================
  function isPromoExpired(validUntil) {
    if (!validUntil) return false;
    const raw = String(validUntil).trim();
    if (!raw) return false;
    const endMs = raw.length <= 10 ? new Date(raw + "T23:59:59").getTime() : new Date(raw).getTime();
    if (isNaN(endMs)) return false;
    return endMs < Date.now();
  }

  function formatPromoDate(validUntil) {
    if (!validUntil) return "Tanpa batas waktu";
    const raw = String(validUntil).trim();
    if (!raw) return "Tanpa batas waktu";
    const d = new Date(raw.length <= 10 ? raw + "T00:00:00" : raw);
    if (isNaN(d.getTime())) return raw;
    return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
  }

  function renderVouchersAndBundlesView() {
    const container = document.getElementById("module-container");
    if (!container) return;
    const st = getCoreAppState();
    const vouchers = st?.vouchers || [];
    const bundles = st?.comboBundles || [];

    container.innerHTML = `
      <div class="space-y-6 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">🎟️ Voucher Diskon &amp; Bundling Paket (Combo Menu)</h2>
            <p class="text-xs text-slate-400">Buat, edit, dan atur masa aktif kode voucher maupun paket hemat (misal: Kopi + Croissant Rp 45.000).</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" onclick="window.fnbActions.openAddVoucherModal()" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold cursor-pointer">+ Buat Voucher</button>
            <button type="button" onclick="window.fnbActions.openAddBundleModal()" class="px-3.5 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">+ Buat Paket Combo</button>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <h3 class="text-sm font-black">Kode Voucher &amp; Promo (Min. Belanja &amp; Kuota)</h3>
            <div class="space-y-2">
              ${
                vouchers.length === 0
                  ? `<div class="p-6 text-center text-slate-400">Belum ada voucher.</div>`
                  : vouchers
                      .map((v) => {
                        const quota = getVoucherQuota(v);
                        const usedCnt = getVoucherUsedCount(v);
                        const exhausted = usedCnt >= quota;
                        const expired = !exhausted && isPromoExpired(v.validUntil);
                        const statusLabel = exhausted ? "KUOTA HABIS" : expired ? "KADALUARSA" : "AKTIF";
                        const statusClass = exhausted
                          ? "bg-slate-500/20 text-slate-400"
                          : expired
                          ? "bg-rose-500/20 text-rose-500"
                          : "bg-emerald-500/20 text-emerald-500";
                        const discText =
                          String(v.discountType || "FIXED").toUpperCase() === "PERCENT"
                            ? `${Number(v.discountValue || 0)}%${Number(v.maxDiscount || 0) > 0 ? ` (Maks ${formatRupiah(v.maxDiscount)})` : ""}`
                            : formatRupiah(v.discountValue ?? v.discountAmount);
                        return `
                  <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="flex items-center gap-2 flex-wrap">
                        <span class="font-mono font-black text-emerald-500">${escapeHtml(v.code)}</span>
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${statusClass}">${statusLabel}</span>
                      </div>
                      <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Potongan <b>${escapeHtml(discText)}</b> • Min. Belanja: <b>${formatRupiah(v.minPurchase || 0)}</b>
                      </div>
                      <div class="text-[10px] text-slate-400 mt-0.5">
                        Kuota: <b>${usedCnt}/${quota}</b> dipakai • Berlaku s/d: <b>${escapeHtml(formatPromoDate(v.validUntil))}</b>
                      </div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <button type="button" onclick="window.fnbActions.openEditVoucherModal('${escapeHtml(v.id)}')" class="px-2.5 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 font-bold cursor-pointer">✏️ Edit</button>
                      <button type="button" onclick="window.fnbActions.confirmDeleteVoucher('${escapeHtml(v.id)}')" class="px-2 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-500 font-bold cursor-pointer">🗑️</button>
                    </div>
                  </div>
                `;
                      })
                      .join("")
              }
            </div>
          </div>

          <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <h3 class="text-sm font-black">Paket Hemat (Combo Menu)</h3>
            <div class="space-y-2">
              ${
                bundles.length === 0
                  ? `<div class="p-6 text-center text-slate-400">Belum ada paket combo.</div>`
                  : bundles
                      .map((b) => {
                        const expired = isPromoExpired(b.validUntil);
                        const statusLabel = expired ? "KADALUARSA" : "AKTIF";
                        const statusClass = expired
                          ? "bg-rose-500/20 text-rose-500"
                          : "bg-emerald-500/20 text-emerald-500";
                        return `
                  <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-between gap-3">
                    <div class="min-w-0">
                      <div class="flex items-center gap-2 flex-wrap">
                        <span class="font-extrabold truncate">${escapeHtml(b.name)}</span>
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${statusClass}">${statusLabel}</span>
                      </div>
                      <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">${escapeHtml(b.itemsDesc || "-")}</div>
                      <div class="text-[10px] text-slate-400 mt-0.5">Masa aktif s/d: <b>${escapeHtml(formatPromoDate(b.validUntil))}</b></div>
                    </div>
                    <div class="text-right shrink-0 space-y-1.5">
                      <div class="font-black text-amber-500">${formatRupiah(b.price)}</div>
                      <div class="flex items-center justify-end gap-1">
                        <button type="button" onclick="window.fnbActions.openEditBundleModal('${escapeHtml(b.id)}')" class="px-2 py-1 rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 font-bold cursor-pointer">✏️</button>
                        <button type="button" onclick="window.fnbActions.confirmDeleteBundle('${escapeHtml(b.id)}')" class="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-500 font-bold cursor-pointer">🗑️</button>
                        <button type="button" onclick="window.fnbActions.addBundleToPosCart('${escapeHtml(b.id)}')" class="px-2.5 py-1 rounded-lg ${expired ? "bg-slate-400/30 text-slate-400 cursor-not-allowed" : "bg-navy-900 text-cyanbrand-400 cursor-pointer"} font-bold">+ Kasir</button>
                      </div>
                    </div>
                  </div>
                `;
                      })
                      .join("")
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 10C. HALAMAN STOCK OPNAME CEPAT VIA HP / SCAN & BAHAN BAKU BOM
  // ==========================================================================
  function renderQuickStockOpnameView() {
    const container = document.getElementById("module-container");
    if (!container) return;
    const st = getCoreAppState();
    const products = st?.products || [];
    const logs = st?.stockOpnameLogs || [];
    const firstProd = products[0] || null;

    container.innerHTML = `
      <div class="space-y-5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">📦 Stock Opname Cepat via HP / Scanner</h2>
            <p class="text-xs text-slate-400">Scan barcode (kamera HP / scanner Bluetooth/USB) agar produk &amp; stok sistem otomatis tampil, lalu isi stok fisik.</p>
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div class="flex flex-wrap items-center gap-2">
            <input id="opname-barcode-input" type="text" placeholder="🔍 Scan / ketik Barcode atau SKU lalu tekan Enter..." onkeydown="if(event.key==='Enter'){event.preventDefault();window.fnbActions.scanOpnameBarcode();}" class="flex-1 min-w-[220px] px-3 py-2.5 rounded-xl border-2 border-cyan-500/40 bg-white dark:bg-slate-950 font-mono text-xs focus:outline-none focus:border-cyan-500" />
            <button type="button" onclick="window.fnbActions.scanOpnameBarcode()" class="px-3.5 py-2.5 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">
              Cari Barcode
            </button>
            <button type="button" onclick="window.fnbActions.openOpnameCameraScanner()" class="px-3.5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-extrabold cursor-pointer">
              📷 Scan Kamera HP
            </button>
          </div>

          <div id="opname-selected-info" class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            ${
              firstProd
                ? `<div>
                    <div class="font-black text-sm">${escapeHtml(firstProd.name)}</div>
                    <div class="text-[11px] text-slate-400 font-mono">Barcode/SKU: ${escapeHtml(firstProd.barcode || firstProd.sku || firstProd.id)}</div>
                  </div>
                  <div class="text-right">
                    <div class="text-[10px] text-slate-400 uppercase font-bold">Stok Sistem</div>
                    <div class="text-lg font-black text-cyan-500">${Number(firstProd.stock || 0)}</div>
                  </div>`
                : `<div class="text-slate-400">Belum ada produk.</div>`
            }
          </div>

          <div class="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div class="md:col-span-2">
              <label class="block font-bold mb-1">Atau Pilih Produk Manual</label>
              <select id="opname-prod-id" onchange="window.fnbActions.onOpnameProductChange()" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                ${products
                  .map(
                    (p) =>
                      `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} [${escapeHtml(p.barcode || p.sku || "-")}] (Stok: ${Number(p.stock || 0)})</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div>
              <label class="block font-bold mb-1">Stok Fisik Aktual <span id="opname-diff-preview" class="ml-1 font-mono text-[10px]"></span></label>
              <input id="opname-actual-qty" type="number" placeholder="Isi jumlah fisik..." oninput="window.fnbActions.previewOpnameDiff()" onkeydown="if(event.key==='Enter'){event.preventDefault();window.fnbActions.submitQuickStockOpname();}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <button type="button" onclick="window.fnbActions.submitQuickStockOpname()" class="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black cursor-pointer">
              Simpan Selisih
            </button>
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
              <tr>
                <th class="p-3">Waktu</th>
                <th class="p-3">Produk</th>
                <th class="p-3 text-right">Sistem</th>
                <th class="p-3 text-right">Fisik</th>
                <th class="p-3 text-right">Selisih</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                logs.length === 0
                  ? `<tr><td colspan="5" class="p-8 text-center text-slate-400">Belum ada riwayat stock opname.</td></tr>`
                  : logs
                      .map(
                        (l) => `
                  <tr>
                    <td class="p-3 font-mono">${new Date(l.date).toLocaleString("id-ID")}</td>
                    <td class="p-3 font-bold">${escapeHtml(l.productName)}</td>
                    <td class="p-3 text-right">${l.systemQty}</td>
                    <td class="p-3 text-right font-bold">${l.actualQty}</td>
                    <td class="p-3 text-right font-black ${l.diff < 0 ? "text-rose-500" : l.diff > 0 ? "text-emerald-500" : "text-slate-400"}">${l.diff > 0 ? "+" : ""}${l.diff}</td>
                  </tr>
                `
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-black">🥛 Bahan Baku (Resep BOM) &amp; Peringatan Stok Menipis</h3>
              <p class="text-[11px] text-slate-400">Otomatis terpotong saat menu F&amp;B terjual via Kasir POS maupun QR Self-Order.</p>
            </div>
            <div class="flex gap-2">
              <button type="button" onclick="window.fnbActions.showLowStockAlertsModal()" class="px-3 py-1.5 rounded-xl bg-rose-500/15 text-rose-500 font-extrabold cursor-pointer">
                ⚠️ Stok Menipis (${getLowStockMaterials().length})
              </button>
              <button type="button" onclick="window.fnbActions.openAddRawMaterialModal()" class="px-3 py-1.5 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">
                + Tambah Bahan Baku
              </button>
            </div>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
                <tr>
                  <th class="p-2.5">Nama Bahan</th>
                  <th class="p-2.5 text-right">Stok Saat Ini</th>
                  <th class="p-2.5 text-right">Batas Min.</th>
                  <th class="p-2.5 text-right">HPP / Unit</th>
                  <th class="p-2.5 text-right">Status</th>
                  <th class="p-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
                ${
                  (st?.rawMaterials || []).length === 0
                    ? `<tr><td colspan="6" class="p-6 text-center text-slate-400">Belum ada bahan baku. Klik "+ Tambah Bahan Baku" (contoh: Biji Kopi, Susu UHT, Cup 16oz).</td></tr>`
                    : (st?.rawMaterials || [])
                        .map((m) => {
                          const isLow = Number(m.minStock || 0) > 0 && Number(m.stock || 0) <= Number(m.minStock || 0);
                          return `
                    <tr>
                      <td class="p-2.5 font-extrabold">${escapeHtml(m.name)}</td>
                      <td class="p-2.5 text-right font-mono font-bold ${isLow ? "text-rose-500" : ""}">${Number(m.stock || 0)} ${escapeHtml(m.unit || "")}</td>
                      <td class="p-2.5 text-right font-mono text-slate-400">${Number(m.minStock || 0)} ${escapeHtml(m.unit || "")}</td>
                      <td class="p-2.5 text-right font-mono">${formatRupiah(m.costPerUnit || 0)}</td>
                      <td class="p-2.5 text-right">
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${isLow ? "bg-rose-500/20 text-rose-500" : "bg-emerald-500/20 text-emerald-500"}">${isLow ? "MENIPIS" : "AMAN"}</span>
                      </td>
                      <td class="p-2.5 text-right space-x-1">
                        <button type="button" onclick="window.fnbActions.openEditRawMaterialModal('${escapeHtml(m.id)}')" class="px-2 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">✏️</button>
                        <button type="button" onclick="window.fnbActions.confirmDeleteRawMaterial('${escapeHtml(m.id)}')" class="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-500 font-bold cursor-pointer">🗑️</button>
                      </td>
                    </tr>
                  `;
                        })
                        .join("")
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 10D. HALAMAN BUKA / TUTUP SHIFT KASIR (CASH DRAWER & Z-REPORT)
  // ==========================================================================
  function renderCashShiftView() {
    const container = document.getElementById("module-container");
    if (!container) return;
    const st = getCoreAppState();
    const activeShift = getActiveCashShift();
    const stats = computeShiftStats(activeShift);
    const closedShifts = (st?.cashShifts || []).filter((s) => s.status === "CLOSED");

    container.innerHTML = `
      <div class="space-y-5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">💵 Buka / Tutup Shift Kasir (Cash Drawer)</h2>
            <p class="text-xs text-slate-400">Kelola modal awal laci, kas masuk/keluar operasional, dan rekonsiliasi selisih uang tunai saat tutup shift.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            ${
              activeShift
                ? `<button type="button" onclick="window.fnbActions.openCashMovementModal('KAS_MASUK')" class="px-3.5 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">+ Kas Masuk</button>
                   <button type="button" onclick="window.fnbActions.openCashMovementModal('KAS_KELUAR')" class="px-3.5 py-2 rounded-xl bg-amber-500 text-navy-950 font-extrabold cursor-pointer">- Kas Keluar</button>
                   <button type="button" onclick="window.fnbActions.printShiftReport('${escapeHtml(activeShift.id)}')" class="px-3.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-extrabold cursor-pointer">🖨️ Cetak Ringkasan</button>
                   <button type="button" onclick="window.fnbActions.openCloseCashShiftModal()" class="px-3.5 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">🔴 Tutup Shift</button>`
                : `<button type="button" onclick="window.fnbActions.openCashShiftModal()" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black shadow cursor-pointer">🟢 Buka Shift Kasir Baru</button>`
            }
          </div>
        </div>

        ${
          activeShift
            ? `
          <div class="rounded-2xl border-2 border-emerald-500/50 bg-emerald-500/5 p-4 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
              <div>
                <span class="px-2.5 py-0.5 rounded-full bg-emerald-500 text-white text-[10px] font-black">SHIFT AKTIF</span>
                <span class="ml-2 font-black text-sm">Kasir: ${escapeHtml(activeShift.cashierName)}</span>
              </div>
              <div class="text-[11px] font-mono text-slate-400">Mulai: ${new Date(activeShift.openedAt).toLocaleString("id-ID")} • ${stats.totalTxCount} transaksi</div>
            </div>

            <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <div class="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div class="text-[10px] text-slate-400 font-bold">Modal Awal</div>
                <div class="text-sm font-black mt-0.5">${formatRupiah(activeShift.openingCash)}</div>
              </div>
              <div class="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div class="text-[10px] text-slate-400 font-bold">Penjualan Tunai</div>
                <div class="text-sm font-black text-emerald-500 mt-0.5">${formatRupiah(stats.cashSales)}</div>
              </div>
              <div class="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div class="text-[10px] text-slate-400 font-bold">Kas Masuk (+)</div>
                <div class="text-sm font-black text-cyan-500 mt-0.5">${formatRupiah(stats.cashIn)}</div>
              </div>
              <div class="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div class="text-[10px] text-slate-400 font-bold">Kas Keluar (-)</div>
                <div class="text-sm font-black text-rose-500 mt-0.5">${formatRupiah(stats.cashOut)}</div>
              </div>
              <div class="p-3 rounded-xl bg-navy-900 text-cyanbrand-400 border border-cyan-500/40">
                <div class="text-[10px] text-cyan-300/80 font-bold">Saldo Laci (Expected)</div>
                <div class="text-sm font-black mt-0.5">${formatRupiah(stats.expectedCash)}</div>
              </div>
              <div class="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div class="text-[10px] text-slate-400 font-bold">Non-Tunai (QRIS/EDC)</div>
                <div class="text-sm font-black text-amber-500 mt-0.5">${formatRupiah(stats.nonCashSales)}</div>
              </div>
            </div>

            <div class="space-y-2">
              <div class="font-black text-xs">Riwayat Kas Masuk / Kas Keluar Shift Ini</div>
              ${
                (activeShift.movements || []).length === 0
                  ? `<div class="p-4 rounded-xl bg-white/60 dark:bg-slate-900/60 text-center text-slate-400">Belum ada kas masuk/keluar operasional pada shift ini.</div>`
                  : `<div class="space-y-1.5">
                      ${activeShift.movements
                        .map(
                          (mv) => `
                        <div class="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                          <div>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${mv.type === "KAS_MASUK" ? "bg-emerald-500/20 text-emerald-500" : "bg-rose-500/20 text-rose-500"}">${mv.type === "KAS_MASUK" ? "MASUK" : "KELUAR"}</span>
                            <span class="ml-2 font-bold">${escapeHtml(mv.note || "-")}</span>
                            <div class="text-[10px] text-slate-400 font-mono mt-0.5">${new Date(mv.date).toLocaleString("id-ID")}</div>
                          </div>
                          <div class="font-black font-mono ${mv.type === "KAS_MASUK" ? "text-emerald-500" : "text-rose-500"}">${mv.type === "KAS_MASUK" ? "+" : "-"}${formatRupiah(mv.amount)}</div>
                        </div>
                      `
                        )
                        .join("")}
                    </div>`
              }
            </div>
          </div>
        `
            : `<div class="p-10 rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
                <div class="text-3xl">💰</div>
                <div class="font-black text-sm">Belum Ada Shift Kasir yang Dibuka</div>
                <p class="text-slate-400">Klik <b>Buka Shift Kasir Baru</b> untuk mencatat modal awal laci sebelum mulai transaksi.</p>
              </div>`
        }

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <div class="p-3.5 font-black border-b border-slate-200 dark:border-slate-800">Riwayat Tutup Shift (Z-Report)</div>
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
              <tr>
                <th class="p-3">Kasir</th>
                <th class="p-3">Waktu Shift</th>
                <th class="p-3 text-right">Modal Awal</th>
                <th class="p-3 text-right">Expected</th>
                <th class="p-3 text-right">Kas Fisik</th>
                <th class="p-3 text-right">Selisih</th>
                <th class="p-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                closedShifts.length === 0
                  ? `<tr><td colspan="7" class="p-6 text-center text-slate-400">Belum ada riwayat shift yang ditutup.</td></tr>`
                  : closedShifts
                      .map(
                        (s) => `
                  <tr>
                    <td class="p-3 font-extrabold">${escapeHtml(s.cashierName)}</td>
                    <td class="p-3 font-mono text-[11px]">${new Date(s.openedAt).toLocaleString("id-ID")} → ${new Date(s.closedAt).toLocaleTimeString("id-ID")}</td>
                    <td class="p-3 text-right font-mono">${formatRupiah(s.openingCash)}</td>
                    <td class="p-3 text-right font-mono">${formatRupiah(s.expectedCash)}</td>
                    <td class="p-3 text-right font-mono font-bold">${formatRupiah(s.actualCash)}</td>
                    <td class="p-3 text-right font-mono font-black ${Number(s.variance) < 0 ? "text-rose-500" : Number(s.variance) > 0 ? "text-emerald-500" : "text-slate-400"}">${Number(s.variance) > 0 ? "+" : ""}${formatRupiah(s.variance)}</td>
                    <td class="p-3 text-right">
                      <button type="button" onclick="window.fnbActions.printShiftReport('${escapeHtml(s.id)}')" class="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">🖨️ Z-Report</button>
                    </td>
                  </tr>
                `
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 10E. HALAMAN ANALITIK JAM RAMAI (PEAK HOUR) & LAPORAN FOOD WASTE / VOID
  // ==========================================================================
  function getAnalyticsFilteredData(period) {
    const st = getCoreAppState();
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const last30Ms = Date.now() - 30 * 86400000;

    const inPeriod = (dateStr) => {
      if (period === "ALL") return true;
      const ms = new Date(dateStr || 0).getTime();
      if (isNaN(ms)) return false;
      if (period === "TODAY") return ms >= startOfToday;
      if (period === "MONTH") return ms >= startOfMonth;
      if (period === "30D") return ms >= last30Ms;
      return true;
    };

    const txs = (st?.transactions || []).filter((t) => inPeriod(t.date));
    const wasteLogs = (st?.wasteLogs || []).filter((w) => inPeriod(w.date));

    const knownRefs = new Set(wasteLogs.map((w) => w.ref).filter(Boolean));
    (st?.journals || []).forEach((j) => {
      if (!inPeriod(j.date) || knownRefs.has(j.ref)) return;
      const entry = (j.entries || []).find((e) => String(e.accountCode) === "5205" && Number(e.debit || 0) > 0);
      if (entry) {
        wasteLogs.push({
          id: j.id,
          ref: j.ref,
          date: j.date,
          itemName: j.description || "Waste / Void Dapur",
          qty: 1,
          unitCost: Number(entry.debit),
          totalCost: Number(entry.debit),
          division: "FNB",
          tableNumber: "-",
          reason: "Jurnal 5205"
        });
      }
    });

    return { txs, wasteLogs };
  }

  function renderAnalyticsAndWasteView() {
    const container = document.getElementById("module-container");
    if (!container) return;
    const st = getCoreAppState();
    const period = fnbState.activeAnalyticsPeriod || "MONTH";
    const { txs, wasteLogs } = getAnalyticsFilteredData(period);

    const totalRevenue = txs.reduce((s, t) => s + Number(t.total || t.grandTotal || 0), 0);
    const totalWasteCost = wasteLogs.reduce((s, w) => s + Number(w.totalCost || 0), 0);
    const totalWasteQty = wasteLogs.reduce((s, w) => s + Number(w.qty || 1), 0);

    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, txCount: 0, revenue: 0 }));
    txs.forEach((t) => {
      const d = new Date(t.date || 0);
      if (isNaN(d.getTime())) return;
      const h = d.getHours();
      hours[h].txCount += 1;
      hours[h].revenue += Number(t.total || t.grandTotal || 0);
    });
    const maxHourTx = Math.max(1, ...hours.map((h) => h.txCount));
    const peakHourObj = hours.reduce((best, cur) => (cur.txCount > best.txCount ? cur : best), hours[0]);

    const menuMap = new Map();
    const products = st?.products || [];
    txs.forEach((t) => {
      (t.items || []).forEach((it) => {
        if (Number(it.price || 0) < 0 || it.isBillDiscountLine || it.isVoucherLine) return;
        const key = String(it.productId || it.id || it.name);
        const prod = products.find((p) => String(p.id) === String(it.productId || it.id));
        const qty = Math.max(1, Number(it.qty || 1));
        const rev = Number(it.price || 0) * qty;
        const cost = Number(it.cost ?? prod?.cost ?? 0) * qty;
        const prev = menuMap.get(key) || {
          name: it.name || prod?.name || "Menu",
          division: resolveProductDivision(it),
          qty: 0,
          revenue: 0,
          cost: 0
        };
        prev.qty += qty;
        prev.revenue += rev;
        prev.cost += cost;
        menuMap.set(key, prev);
      });
    });
    const topMenus = Array.from(menuMap.values())
      .map((m) => ({
        ...m,
        profit: m.revenue - m.cost,
        marginPct: m.revenue > 0 ? Math.round(((m.revenue - m.cost) / m.revenue) * 100) : 0
      }))
      .sort((a, b) => b.profit - a.profit)
      .slice(0, 15);

    const periods = [
      { id: "TODAY", label: "Hari Ini" },
      { id: "MONTH", label: "Bulan Ini" },
      { id: "30D", label: "30 Hari Terakhir" },
      { id: "ALL", label: "Semua Waktu" }
    ];

    container.innerHTML = `
      <div class="space-y-5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">📊 Analitik Jam Ramai (Peak Hour) &amp; Laporan Waste</h2>
            <p class="text-xs text-slate-400">Pantau jam tersibuk, menu paling menguntungkan, dan kerugian bahan baku akibat void dapur.</p>
          </div>
          <div class="flex flex-wrap gap-1.5">
            ${periods
              .map(
                (p) => `<button type="button" onclick="window.fnbActions.setAnalyticsPeriod('${p.id}')" class="px-3 py-1.5 rounded-xl font-extrabold cursor-pointer ${
                  period === p.id ? "bg-cyanbrand-500 text-navy-950 shadow" : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                }">${p.label}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div class="text-[11px] text-slate-400 font-bold">Total Omzet</div>
            <div class="text-lg font-black text-emerald-500 mt-1">${formatRupiah(totalRevenue)}</div>
          </div>
          <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div class="text-[11px] text-slate-400 font-bold">Total Transaksi</div>
            <div class="text-lg font-black text-cyan-500 mt-1">${txs.length} struk</div>
          </div>
          <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div class="text-[11px] text-slate-400 font-bold">Jam Tersibuk (Peak Hour)</div>
            <div class="text-lg font-black text-amber-500 mt-1">${peakHourObj.txCount > 0 ? `${String(peakHourObj.hour).padStart(2, "0")}:00 (${peakHourObj.txCount} tx)` : "-"}</div>
          </div>
          <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-rose-500/40">
            <div class="text-[11px] text-rose-400 font-bold">Kerugian Food Waste / Void</div>
            <div class="text-lg font-black text-rose-500 mt-1">${formatRupiah(totalWasteCost)} <span class="text-[10px] font-bold text-slate-400">(${totalWasteQty} item)</span></div>
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <h3 class="text-sm font-black">⏰ Grafik Jam Ramai (00:00 – 23:00)</h3>
          <div class="overflow-x-auto pb-2">
            <div class="min-w-[600px] h-44 flex items-end gap-1.5 pt-6 border-b border-slate-200 dark:border-slate-800">
              ${hours
                .map((h) => {
                  const pct = h.txCount > 0 ? Math.max(8, Math.round((h.txCount / maxHourTx) * 100)) : 2;
                  const isPeak = peakHourObj.txCount > 0 && h.hour === peakHourObj.hour;
                  return `
                  <div class="flex-1 flex flex-col items-center gap-1 h-full justify-end" title="${String(h.hour).padStart(2, "0")}:00 — ${h.txCount} transaksi (${formatRupiah(h.revenue)})">
                    ${h.txCount > 0 ? `<span class="text-[9px] font-black ${isPeak ? "text-amber-500" : "text-slate-400"}">${h.txCount}</span>` : ""}
                    <div class="w-full rounded-t-md ${isPeak ? "bg-amber-500" : h.txCount > 0 ? "bg-cyan-500" : "bg-slate-200 dark:bg-slate-800"}" style="height:${pct}%"></div>
                    <span class="text-[9px] font-mono text-slate-400">${String(h.hour).padStart(2, "0")}</span>
                  </div>
                `;
                })
                .join("")}
            </div>
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <div class="p-3.5 font-black border-b border-slate-200 dark:border-slate-800">🏆 Top Menu Paling Menguntungkan</div>
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
              <tr>
                <th class="p-3">Menu</th>
                <th class="p-3">Divisi</th>
                <th class="p-3 text-right">Terjual</th>
                <th class="p-3 text-right">Omzet</th>
                <th class="p-3 text-right">Est. HPP</th>
                <th class="p-3 text-right">Laba Kotor</th>
                <th class="p-3 text-right">Margin</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                topMenus.length === 0
                  ? `<tr><td colspan="7" class="p-6 text-center text-slate-400">Belum ada data penjualan pada periode ini.</td></tr>`
                  : topMenus
                      .map(
                        (m) => `
                  <tr>
                    <td class="p-3 font-extrabold">${escapeHtml(m.name)}</td>
                    <td class="p-3"><span class="px-2 py-0.5 rounded-full text-[10px] font-black ${m.division === "FNB" ? "bg-amber-500/20 text-amber-500" : "bg-cyan-500/20 text-cyan-500"}">${escapeHtml(m.division)}</span></td>
                    <td class="p-3 text-right font-mono font-bold">${m.qty}</td>
                    <td class="p-3 text-right font-mono">${formatRupiah(m.revenue)}</td>
                    <td class="p-3 text-right font-mono text-slate-400">${formatRupiah(m.cost)}</td>
                    <td class="p-3 text-right font-mono font-black text-emerald-500">${formatRupiah(m.profit)}</td>
                    <td class="p-3 text-right font-mono font-bold">${m.marginPct}%</td>
                  </tr>
                `
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <div class="p-3.5 font-black border-b border-slate-200 dark:border-slate-800 text-rose-500">🗑️ Laporan Food Waste, Spoilage &amp; Void Dapur (Akun 5205)</div>
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
              <tr>
                <th class="p-3">Waktu</th>
                <th class="p-3">Item / Keterangan</th>
                <th class="p-3">Meja</th>
                <th class="p-3">Alasan</th>
                <th class="p-3 text-right">Qty</th>
                <th class="p-3 text-right">Total Kerugian</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                wasteLogs.length === 0
                  ? `<tr><td colspan="6" class="p-6 text-center text-slate-400">Tidak ada catatan waste / void dapur pada periode ini.</td></tr>`
                  : wasteLogs
                      .map(
                        (w) => `
                  <tr>
                    <td class="p-3 font-mono text-[11px]">${new Date(w.date).toLocaleString("id-ID")}</td>
                    <td class="p-3 font-bold">${escapeHtml(w.itemName)}</td>
                    <td class="p-3 font-mono">${escapeHtml(w.tableNumber || "-")}</td>
                    <td class="p-3 text-slate-400">${escapeHtml(w.reason || "-")}</td>
                    <td class="p-3 text-right font-mono">${w.qty || 1}</td>
                    <td class="p-3 text-right font-mono font-black text-rose-500">${formatRupiah(w.totalCost || 0)}</td>
                  </tr>
                `
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 10F. HALAMAN ABSENSI SELFIE & JAM KERJA KASIR
  // ==========================================================================
  function renderStaffAttendanceView() {
    const container = document.getElementById("module-container");
    if (!container) return;
    const st = getCoreAppState();
    const logs = st?.attendanceLogs || [];

    container.innerHTML = `
      <div class="space-y-5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">📸 Absensi Selfie &amp; Jam Kerja Karyawan</h2>
            <p class="text-xs text-slate-400">Pencatatan Clock-In / Clock-Out kasir &amp; staf lengkap dengan verifikasi foto kamera.</p>
          </div>
          <div class="flex gap-2">
            <button type="button" onclick="window.fnbActions.openSelfieAttendanceModal('CLOCK_IN')" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">🟢 Clock-In (Masuk)</button>
            <button type="button" onclick="window.fnbActions.openSelfieAttendanceModal('CLOCK_OUT')" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">🔴 Clock-Out (Pulang)</button>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          ${
            logs.length === 0
              ? `<div class="col-span-full p-10 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-400">Belum ada data absensi hari ini.</div>`
              : logs
                  .map(
                    (a) => `
              <div class="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-3">
                ${
                  a.photo
                    ? `<img src="${escapeHtml(a.photo)}" class="w-14 h-14 rounded-xl object-cover border border-slate-700 shrink-0" />`
                    : `<div class="w-14 h-14 rounded-xl bg-slate-800 flex items-center justify-center text-xl shrink-0">👤</div>`
                }
                <div class="min-w-0">
                  <div class="font-black truncate">${escapeHtml(a.staffName)}</div>
                  <div class="text-[11px] font-bold ${a.type === "CLOCK_IN" ? "text-emerald-500" : "text-rose-500"}">${
                      a.type === "CLOCK_IN" ? "MASUK (CLOCK-IN)" : "PULANG (CLOCK-OUT)"
                    }</div>
                  <div class="text-[10px] text-slate-400 font-mono">${new Date(a.time).toLocaleString("id-ID")}</div>
                </div>
              </div>
            `
                  )
                  .join("")
          }
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 11. DIGITAL SELF-ORDER QR MENU (TAMU SCAN BARCODE MEJA)
  // ==========================================================================
  async function launchCustomerQrOrderScreen(tableNumber) {
    const params = new URLSearchParams(window.location.search);
    const tenantFromUrl = params.get("tenant");
    const tenantId = tenantFromUrl
      ? String(tenantFromUrl).trim().toUpperCase().replace(/^TENANT_/, "")
      : getFnbTenantId();
    const st = getCoreAppState();
    const sb = getSupaClient();
    const localCatalog = Array.isArray(st?.products) ? st.products : [];

    document.body.innerHTML = `
      <div class="min-h-screen bg-slate-950 text-white font-sans flex flex-col">
        <header class="sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-4 py-3 flex items-center justify-between gap-2">
          <div>
            <div class="text-[10px] uppercase tracking-widest text-cyan-400 font-bold">${escapeHtml(
              st?.config?.storeName || "ARTUR DIGITAL MENU"
            )}</div>
            <h1 class="text-base font-black">Meja ${escapeHtml(tableNumber)} — Self Order</h1>
          </div>
          <button type="button" onclick="window.fnbActions.qrCallWaiter('${escapeHtml(
            tableNumber
          )}', '${escapeHtml(tenantId)}')" class="px-3 py-1.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-black shadow cursor-pointer">
            🔔 Panggil / Bill
          </button>
        </header>

        <main class="flex-1 p-4 space-y-4 max-w-2xl w-full mx-auto pb-28">
          <input id="qr-search" type="text" placeholder="🔍 Cari kopi, makanan, snack..." oninput="window.fnbActions.renderQrMenuList()" class="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm focus:outline-none focus:border-cyan-500" />
          <div id="qr-cat-tabs" class="flex gap-2 overflow-x-auto pb-1"></div>
          <div id="qr-menu-list" class="grid grid-cols-1 gap-3">
            <div class="p-8 text-center text-slate-400 text-xs">Memuat daftar menu terbaru dari Cloud...</div>
          </div>
        </main>

        <div id="qr-cart-bar" class="fixed bottom-0 inset-x-0 bg-slate-900 border-t border-slate-800 p-3.5 max-w-2xl mx-auto hidden">
          <div class="flex items-center justify-between gap-3">
            <div>
              <div class="text-[11px] text-slate-400"><span id="qr-cart-count">0</span> Item dipilih</div>
              <div id="qr-cart-total" class="text-base font-black text-cyan-400">Rp 0</div>
            </div>
            <button type="button" onclick="window.fnbActions.openQrCheckoutSheet('${escapeHtml(
              tableNumber
            )}', '${escapeHtml(tenantId)}')" class="px-5 py-2.5 rounded-xl bg-cyan-500 text-slate-950 text-xs font-black shadow-lg cursor-pointer">
              Kirim ke Dapur →
            </button>
          </div>
        </div>
      </div>
    `;

    let catalog = [];
    if (sb && tenantId && tenantId !== "DEFAULT_TENANT") {
      try {
        const { data, error } = await sb
          .from("artur_products")
          .select("*")
          .eq("tenant_id", tenantId)
          .eq("is_active", true)
          .order("category", { ascending: true });
        if (!error && Array.isArray(data) && data.length > 0) {
          catalog = data.map((r) => ({
            id: r.product_id || r.id,
            name: r.name,
            category: r.category || "Umum",
            price: Number(r.price || 0),
            cost: Number(r.cost || 0),
            stock: Number(r.stock || 0),
            sku: r.sku || "",
            imageUrl: r.image_url || "",
            description: r.description || "",
            itemDivision: r.item_division || "FNB",
            kdsStation: r.kds_station || "KITCHEN",
            isBestSeller: Boolean(r.is_best_seller),
            modifiers: Array.isArray(r.modifiers_json) ? r.modifiers_json : [],
            bom: Array.isArray(r.bom_json) ? r.bom_json : []
          }));
        }
      } catch (e) {}
    }
    if (!catalog.length) catalog = localCatalog;

    window._qrState = {
      tenantId,
      tableNumber,
      catalog,
      activeCat: "ALL",
      cart: []
    };
    window.fnbActions.renderQrMenuList();
  }

  // ==========================================================================
  // 12. PUBLIC ACTIONS (DIPANGGIL OLEH TOMBOL UI & MODAL)
  // ==========================================================================
  window.fnbActions = {
    recoverFromBlankScreen: async function (resetSession = true) {
      try {
        localStorage.removeItem(BOOT_PENDING_KEY);
        if (resetSession) {
          localStorage.removeItem(SESSION_SNAP_KEY);
          localStorage.setItem(EXPLICIT_LOGOUT_KEY, "1");
          sessionStorage.clear();
        }
      } catch (e) {}

      try {
        if ("serviceWorker" in navigator && typeof navigator.serviceWorker.getRegistrations === "function") {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
        }
      } catch (e) {}

      try {
        if ("caches" in window && typeof window.caches.keys === "function") {
          const keys = await window.caches.keys();
          await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => {})));
        }
      } catch (e) {}

      try {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.delete("safe");
        nextUrl.searchParams.delete("safe_mode");
        nextUrl.searchParams.delete("reset_session");
        nextUrl.searchParams.set("_r", String(Date.now()));
        window.location.replace(nextUrl.toString());
      } catch (e) {
        window.location.reload();
      }
    },

    refreshAppAndData: async function () {
      if (fnbState.isRefreshing) return;
      fnbState.isRefreshing = true;

      const hdrIcon = document.getElementById("artur-btn-refresh-icon");
      const sbIcon = document.getElementById("sidebar-refresh-icon");
      if (hdrIcon) hdrIcon.classList.add("animate-spin");
      if (sbIcon) sbIcon.classList.add("animate-spin");

      try {
        touchSessionActivity(true);
        captureActiveUserSessionSafely(true);

        if (typeof pullFullCloudSnapshot === "function") {
          try {
            await pullFullCloudSnapshot(false);
          } catch (e) {}
        }

        await pullFnbFromCloud();
        syncHybridModeWithLicense();
        updateSidebarBadges();
        injectHeaderUtilityControls();
        injectHybridModeHeaderControl();
        ensureNoBlankScreenFallback(false);
        rerenderPosScreen();

        fnbState.lastRefreshedAt = Date.now();
        if (typeof showToast === "function") {
          showToast("✅ Tampilan, data & transaksi berhasil diperbarui (tetap login).", "success");
        }
      } catch (e) {
        if (typeof showToast === "function") {
          showToast("Sebagian data gagal dimuat ulang, periksa koneksi internet.", "warning");
        }
      } finally {
        fnbState.isRefreshing = false;
        const hI = document.getElementById("artur-btn-refresh-icon");
        const sI = document.getElementById("sidebar-refresh-icon");
        if (hI) hI.classList.remove("animate-spin");
        if (sI) sI.classList.remove("animate-spin");
      }
    },

    openAutoLogoutSetupModal: function () {
      if (typeof openModal !== "function") return;
      const cfg = getAutoLogoutConfig();
      const presets = [5, 15, 30, 60, 120];
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div class="flex items-center gap-2">
              <span class="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-500 flex items-center justify-center text-lg">⏱️</span>
              <div>
                <h3 class="text-base font-black">Setup Logout Otomatis</h3>
                <p class="text-[11px] text-slate-400">Otomatis keluar hanya jika tidak ada aktivitas (bukan saat refresh).</p>
              </div>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>

          <label class="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 cursor-pointer">
            <div>
              <div class="font-black">Aktifkan Logout Otomatis</div>
              <div class="text-[11px] text-slate-400">Menjaga keamanan kasir saat ditinggal idle tanpa aktivitas.</div>
            </div>
            <input id="inp-autologout-enabled" type="checkbox" ${cfg.enabled ? "checked" : ""} class="w-5 h-5 accent-amber-500" />
          </label>

          <div class="space-y-2">
            <label class="block font-bold">Batas Waktu Tidak Ada Aktivitas (Menit)</label>
            <input id="inp-autologout-minutes" type="number" min="0" max="1440" value="${Number(cfg.timeoutMinutes || 30)}" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm font-bold" />
            <div class="flex flex-wrap gap-1.5">
              ${presets
                .map(
                  (m) =>
                    `<button type="button" onclick="document.getElementById('inp-autologout-enabled').checked=true; document.getElementById('inp-autologout-minutes').value='${m}';" class="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-amber-500/20 font-bold cursor-pointer">${m} mnt</button>`
                )
                .join("")}
              <button type="button" onclick="document.getElementById('inp-autologout-enabled').checked=false; document.getElementById('inp-autologout-minutes').value='0';" class="px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-500 font-bold cursor-pointer">Nonaktifkan</button>
            </div>
          </div>

          <div class="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-700 dark:text-emerald-300 leading-relaxed">
            🛡️ <b>Perlindungan Refresh Aktif:</b> Menekan <b>F5 / Refresh / Reload</b> browser tidak akan membuat Anda logout selama batas waktu idle di atas belum terlewati. Logout manual hanya terjadi jika Anda menekan tombol Logout.
          </div>

          <div class="flex justify-end gap-2 pt-1">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveAutoLogoutSetup()" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 font-black cursor-pointer">Simpan Pengaturan</button>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    saveAutoLogoutSetup: function () {
      const enabled = Boolean(document.getElementById("inp-autologout-enabled")?.checked);
      const mins = Math.max(0, Math.min(1440, Math.round(Number(document.getElementById("inp-autologout-minutes")?.value || 0))));
      const saved = saveAutoLogoutConfigData({ enabled, timeoutMinutes: mins });
      touchSessionActivity(true);
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") {
        showToast(
          saved.enabled
            ? `Auto-Logout diatur ke ${saved.timeoutMinutes} menit tanpa aktivitas.`
            : "Auto-Logout dinonaktifkan (sesi tetap masuk sampai Logout manual).",
          "success"
        );
      }
    },

    stayLoggedInAfterWarning: function () {
      if (fnbState.autoLogoutWarnInterval) {
        clearInterval(fnbState.autoLogoutWarnInterval);
        fnbState.autoLogoutWarnInterval = null;
      }
      fnbState.autoLogoutWarnActive = false;
      touchSessionActivity(true);
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") {
        showToast("Sesi diperpanjang — Anda tetap masuk.", "success");
      }
    },

    performLogoutNow: function () {
      performControlledLogout("Anda telah keluar dari akun.");
    },

    openDownloadAppModal: function () {
      if (typeof openModal !== "function") return;
      const st = getCoreAppState();
      const configuredApkUrl = String(st?.config?.apkDownloadUrl || "").trim();
      const safeApkUrl = isSafeHttpUrl(configuredApkUrl) ? configuredApkUrl : "";
      const canInstallPwa = Boolean(fnbState.deferredInstallPrompt);
      const alreadyInstalled = isStandaloneApp();

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div class="flex items-center gap-2.5">
              <span class="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-cyan-500 text-slate-950 flex items-center justify-center text-xl font-black">📲</span>
              <div>
                <h3 class="text-base font-black">Unduh Sekarang (Aplikasi / APK)</h3>
                <p class="text-[11px] text-slate-400">Pasang ARTUR POS ke HP Android, Tablet, iPhone, atau PC</p>
              </div>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>

          ${
            alreadyInstalled
              ? `<div class="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-500 font-bold">✅ Aplikasi saat ini sudah berjalan dalam mode Terpasang (Standalone App).</div>`
              : ""
          }

          <div class="space-y-2.5">
            <button type="button" onclick="window.fnbActions.triggerInstallPwaApp()" class="w-full p-3.5 rounded-2xl ${
              canInstallPwa
                ? "bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950 shadow-lg"
                : "bg-navy-900 text-cyanbrand-400 border border-cyan-500/40"
            } font-black flex items-center justify-between gap-3 cursor-pointer">
              <span class="text-left">
                <div class="text-sm">⬇️ Unduh Sekarang / Install ke Layar Utama</div>
                <div class="text-[10px] font-bold opacity-80">${
                  canInstallPwa
                    ? "Siap dipasang langsung sebagai Aplikasi (WebAPK) di perangkat ini!"
                    : "Panduan 1 klik pasang sebagai aplikasi di Android, iOS & Desktop"
                }</div>
              </span>
              <span class="text-xl">🚀</span>
            </button>

            ${
              safeApkUrl
                ? `<a href="${escapeHtml(safeApkUrl)}" target="_blank" rel="noopener" class="w-full p-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black flex items-center justify-between">
                    <span>📦 Download File Installer (.APK) Langsung</span>
                    <span>→</span>
                  </a>`
                : ""
            }
          </div>

          <div class="p-3.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 space-y-2">
            <div class="font-black">🔗 Link Langsung File APK (Opsional — Khusus Admin)</div>
            <p class="text-[10px] text-slate-400">Jika Anda punya file <b>.apk</b> di Google Drive / GitHub Releases / Server, tempel link HTTPS-nya di sini:</p>
            <div class="flex gap-2">
              <input id="inp-apk-download-url" type="url" value="${escapeHtml(configuredApkUrl)}" placeholder="https://contoh.com/artur-pos.apk" class="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]" />
              <button type="button" onclick="window.fnbActions.saveApkDownloadUrl()" class="px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-extrabold cursor-pointer">Simpan</button>
            </div>
          </div>

          <div class="flex justify-end">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Tutup</button>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    triggerInstallPwaApp: async function () {
      if (fnbState.deferredInstallPrompt) {
        try {
          fnbState.deferredInstallPrompt.prompt();
          const res = await fnbState.deferredInstallPrompt.userChoice;
          fnbState.deferredInstallPrompt = null;
          if (res?.outcome === "accepted") {
            if (typeof closeModal === "function") closeModal();
            if (typeof showToast === "function") {
              showToast("Instalasi aplikasi dimulai!", "success");
            }
          }
          return;
        } catch (e) {}
      }

      if (typeof openModal === "function") {
        openModal(
          `
          <div class="p-6 space-y-3 text-xs">
            <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <h3 class="text-base font-black">📱 Cara Install Aplikasi ke HP / Laptop</h3>
              <button type="button" onclick="closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
            </div>
            <div class="space-y-2 leading-relaxed">
              <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80">
                <b>🤖 Android (Google Chrome):</b><br/>
                Ketuk ikon menu <b>⋮</b> (pojok kanan atas) → pilih <b>"Install aplikasi"</b> / <b>"Tambahkan ke layar utama"</b>.
              </div>
              <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80">
                <b>🍎 iPhone / iPad (Safari):</b><br/>
                Ketuk ikon <b>Share (Bagikan)</b> → pilih <b>"Add to Home Screen"</b>.
              </div>
              <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80">
                <b>💻 Desktop (Chrome / Edge):</b><br/>
                Klik ikon <b>Install (Monitor dengan panah)</b> di sisi kanan kolom alamat URL browser.
              </div>
            </div>
            <div class="flex justify-end pt-1">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Mengerti</button>
            </div>
          </div>
        `,
          "max-w-md"
        );
      }
    },

    saveApkDownloadUrl: function () {
      const val = String(document.getElementById("inp-apk-download-url")?.value || "").trim();
      if (val && !isSafeHttpUrl(val)) {
        if (typeof showToast === "function") showToast("URL APK harus diawali https:// atau http://", "warning");
        return;
      }
      const st = getCoreAppState();
      if (st) {
        if (!st.config) st.config = {};
        st.config.apkDownloadUrl = val;
        persistCoreStateToCloud();
      }
      if (typeof showToast === "function") showToast("Link unduhan APK berhasil disimpan!", "success");
      window.fnbActions.openDownloadAppModal();
    },

    setTableAreaFilter: function (areaName) {
      fnbState.activeTableAreaFilter = areaName || "ALL";
      renderFnbTablesView();
    },

    acknowledgeAlertAndOpenTable: async function (tableNumber, billId) {
      document.getElementById("fnb-floating-alert-banner")?.remove();
      const sb = getSupaClient();
      const tbl = fnbState.tables.find((t) => t.table_number === tableNumber);
      if (tbl && tbl.status === "MENUNGGU_BILL") {
        tbl.status = tbl.active_bill_id ? "TERISI" : "KOSONG";
        tbl.updated_at = new Date().toISOString();
        saveFnbLocalCache();
        if (sb) {
          safePromise(sb.from("artur_tables").update({ status: tbl.status }).eq("id", tbl.id));
        }
      }
      const bill = fnbState.openBills.find((b) => b.id === billId || b.table_number === tableNumber);
      if (bill) {
        bill.has_unread_qr_order = false;
        if (sb) {
          safePromise(sb.from("artur_open_bills").update({ has_unread_qr_order: false }).eq("id", bill.id));
        }
      }
      switchToCustomFnbTab("fnb_tables");
    },

    clearTableCallStatus: async function (tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      tbl.status = tbl.active_bill_id ? "TERISI" : "KOSONG";
      tbl.updated_at = new Date().toISOString();
      saveFnbLocalCache();
      await syncTablesToCloud([tbl]);
      renderFnbTablesView();
    },

    forceClearTable: async function (tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      const now = new Date().toISOString();
      const tblNumKey = String(tbl.table_number || "").trim().toUpperCase();
      if (tblNumKey) fnbState.recentlyClearedTableNumbers.set(tblNumKey, Date.now());
      const oldBillId = tbl.active_bill_id;
      if (oldBillId) {
        fnbState.recentlyPaidBillIds.set(oldBillId, Date.now());
        const b = fnbState.openBills.find((x) => x.id === oldBillId);
        if (b) {
          b.status = "PAID";
          b.updated_at = now;
        }
      }
      fnbState.openBills.forEach((b) => {
        if (b.status === "OPEN" && String(b.table_number || "").trim().toUpperCase() === tblNumKey) {
          b.status = "PAID";
          b.updated_at = now;
          fnbState.recentlyPaidBillIds.set(b.id, Date.now());
        }
      });
      tbl.status = "KOSONG";
      tbl.active_bill_id = null;
      tbl.merged_into_table_id = null;
      tbl.updated_at = now;
      saveFnbLocalCache();
      updateSidebarBadges();
      renderFnbTablesView();

      const sb = getSupaClient();
      const cleanTenant = getFnbTenantId();
      if (sb) {
        try {
          await sb
            .from("artur_tables")
            .update({ status: "KOSONG", active_bill_id: null, merged_into_table_id: null, updated_at: now })
            .eq("id", tbl.id);
          await sb
            .from("artur_open_bills")
            .update({ status: "PAID", has_unread_qr_order: false, updated_at: now })
            .eq("tenant_id", cleanTenant)
            .eq("table_number", tbl.table_number)
            .eq("status", "OPEN");
        } catch (e) {}
      }
      if (typeof showToast === "function") showToast(`Meja ${tbl.table_number} dikosongkan.`, "success");
    },

    openAddTableModal: function () {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">+ Tambah Meja Baru</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nomor / Nama Meja</label>
              <input id="fnb-new-tbl-num" type="text" placeholder="Contoh: 07 atau VIP-1" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Area / Ruangan</label>
              <input id="fnb-new-tbl-area" type="text" value="Indoor AC" list="fnb-area-list" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              <datalist id="fnb-area-list">
                <option value="Indoor AC"></option>
                <option value="Outdoor / Teras"></option>
                <option value="VIP / Sofa"></option>
              </datalist>
            </div>
            <div>
              <label class="block font-bold mb-1">Kapasitas Kursi</label>
              <input id="fnb-new-tbl-cap" type="number" value="4" min="1" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveNewTable()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Meja</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewTable: async function () {
      const num = (document.getElementById("fnb-new-tbl-num")?.value || "").trim();
      const area = (document.getElementById("fnb-new-tbl-area")?.value || "Indoor AC").trim();
      const cap = Number(document.getElementById("fnb-new-tbl-cap")?.value || 4);
      if (!num) return;

      const tenant = getFnbTenantId();
      const tbl = {
        id: `${tenant}-TBL-${num.replace(/\s+/g, "").toUpperCase()}-${Date.now().toString().slice(-3)}`,
        tenant_id: tenant,
        table_number: num,
        area_name: area,
        capacity: cap,
        status: "KOSONG",
        active_bill_id: null,
        updated_at: new Date().toISOString()
      };
      fnbState.tables.push(tbl);
      saveFnbLocalCache();
      await syncTablesToCloud([tbl]);
      if (typeof closeModal === "function") closeModal();
      renderFnbTablesView();
    },

    deleteTable: async function (tableId) {
      fnbState.tables = fnbState.tables.filter((t) => t.id !== tableId);
      saveFnbLocalCache();
      const sb = getSupaClient();
      if (sb) {
        safePromise(sb.from("artur_tables").delete().eq("id", tableId));
      }
      renderFnbTablesView();
    },

    openMoveTableModal: function (sourceTableId) {
      const srcTbl = fnbState.tables.find((t) => t.id === sourceTableId);
      if (!srcTbl) return;
      const emptyTables = fnbState.tables.filter((t) => t.id !== sourceTableId && t.status === "KOSONG");
      if (!emptyTables.length) {
        if (typeof showToast === "function") showToast("Tidak ada meja kosong tujuan.", "warning");
        return;
      }
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">⇄ Pindah Meja (dari Meja ${escapeHtml(srcTbl.table_number)})</h3>
          <div>
            <label class="block font-bold mb-1">Pilih Meja Kosong Tujuan</label>
            <select id="move-dest-table-id" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
              ${emptyTables.map((t) => `<option value="${escapeHtml(t.id)}">Meja ${escapeHtml(t.table_number)} (${escapeHtml(t.area_name || "-")})</option>`).join("")}
            </select>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.confirmMoveTable('${escapeHtml(sourceTableId)}')" class="px-4 py-2 rounded-xl bg-sky-600 text-white font-extrabold cursor-pointer">Pindahkan Bill</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    confirmMoveTable: async function (sourceTableId) {
      const destId = document.getElementById("move-dest-table-id")?.value;
      const srcTbl = fnbState.tables.find((t) => t.id === sourceTableId);
      const destTbl = fnbState.tables.find((t) => t.id === destId);
      if (!srcTbl || !destTbl) return;

      const bill = fnbState.openBills.find(
        (b) => b.status === "OPEN" && (b.id === srcTbl.active_bill_id || b.table_number === srcTbl.table_number)
      );
      if (!bill) return;

      const now = new Date().toISOString();
      bill.table_id = destTbl.id;
      bill.table_number = destTbl.table_number;
      bill.updated_at = now;

      srcTbl.status = "KOSONG";
      srcTbl.active_bill_id = null;
      srcTbl.updated_at = now;

      destTbl.status = "TERISI";
      destTbl.active_bill_id = bill.id;
      destTbl.updated_at = now;

      saveFnbLocalCache();
      await syncFnbToCloud(bill, null);
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast(`Bill dipindahkan ke Meja ${destTbl.table_number}`, "success");
      renderFnbTablesView();
    },

    openJoinTableModal: function (sourceTableId) {
      const srcTbl = fnbState.tables.find((t) => t.id === sourceTableId);
      if (!srcTbl) return;
      const otherOccupied = fnbState.tables.filter(
        (t) =>
          t.id !== sourceTableId &&
          fnbState.openBills.some((b) => b.status === "OPEN" && (b.id === t.active_bill_id || b.table_number === t.table_number))
      );
      if (!otherOccupied.length) {
        if (typeof showToast === "function") showToast("Tidak ada meja terisi lain untuk digabung.", "warning");
        return;
      }
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">🔗 Gabung Meja (Meja ${escapeHtml(srcTbl.table_number)})</h3>
          <p class="text-slate-400">Seluruh item &amp; tagihan dari Meja ${escapeHtml(srcTbl.table_number)} akan digabungkan ke meja tujuan, lalu Meja ${escapeHtml(srcTbl.table_number)} otomatis kosong.</p>
          <div>
            <label class="block font-bold mb-1">Pilih Meja Tujuan Gabung</label>
            <select id="join-dest-table-id" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
              ${otherOccupied.map((t) => `<option value="${escapeHtml(t.id)}">Meja ${escapeHtml(t.table_number)} (${escapeHtml(t.area_name || "-")})</option>`).join("")}
            </select>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.confirmJoinTable('${escapeHtml(sourceTableId)}')" class="px-4 py-2 rounded-xl bg-indigo-600 text-white font-extrabold cursor-pointer">Gabungkan Bill</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    confirmJoinTable: async function (sourceTableId) {
      const destId = document.getElementById("join-dest-table-id")?.value;
      const srcTbl = fnbState.tables.find((t) => t.id === sourceTableId);
      const destTbl = fnbState.tables.find((t) => t.id === destId);
      if (!srcTbl || !destTbl) return;

      const srcBill = fnbState.openBills.find(
        (b) => b.status === "OPEN" && (b.id === srcTbl.active_bill_id || b.table_number === srcTbl.table_number)
      );
      const destBill = fnbState.openBills.find(
        (b) => b.status === "OPEN" && (b.id === destTbl.active_bill_id || b.table_number === destTbl.table_number)
      );
      if (!srcBill || !destBill) return;

      const now = new Date().toISOString();
      destBill.items_json = [...(destBill.items_json || []), ...(srcBill.items_json || [])];
      destBill.subtotal = destBill.items_json.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
      destBill.grand_total = computeBillTotals(destBill).grandTotal;
      destBill.notes = [destBill.notes, `Gabung dr Meja ${srcTbl.table_number}`].filter(Boolean).join(" | ");
      destBill.updated_at = now;

      srcBill.status = "MERGED";
      srcBill.updated_at = now;
      fnbState.recentlyPaidBillIds.set(srcBill.id, Date.now());

      srcTbl.status = "KOSONG";
      srcTbl.active_bill_id = null;
      srcTbl.updated_at = now;

      saveFnbLocalCache();
      await syncFnbToCloud(destBill, null);
      await syncFnbToCloud(srcBill, null);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast(`Meja ${srcTbl.table_number} digabung ke Meja ${destTbl.table_number}`, "success");
      renderFnbTablesView();
    },

    openSplitBillModal: function (billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill || typeof openModal !== "function") return;
      const items = bill.items_json || [];
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <h3 class="text-base font-black">✂️ Split Bill — Meja ${escapeHtml(bill.table_number)}</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>
          <p class="text-slate-400">Pilih jumlah item yang akan dibayar terpisah sekarang (sisa item tetap terbuka di meja):</p>
          <div class="space-y-2 max-h-60 overflow-y-auto">
            ${items
              .map(
                (it, idx) => `
              <div class="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="font-bold truncate">${escapeHtml(it.name)}</div>
                  <div class="text-[11px] text-amber-500">${formatRupiah(it.price)} • Maks qty: ${it.qty}</div>
                </div>
                <input id="split-qty-${idx}" type="number" min="0" max="${Number(it.qty || 1)}" value="0" class="w-16 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-center font-mono font-bold" />
              </div>
            `
              )
              .join("")}
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.applySplitBillToPos('${escapeHtml(bill.id)}')" class="px-4 py-2 rounded-xl bg-purple-600 text-white font-extrabold cursor-pointer">Bayar Item Terpilih →</button>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    applySplitBillToPos: function (billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      const st = getCoreAppState();
      if (!bill || !st) return;

      const selectedCart = [];
      const paidIndicesQty = {};
      (bill.items_json || []).forEach((it, idx) => {
        const val = Math.min(Number(it.qty || 1), Math.max(0, Number(document.getElementById(`split-qty-${idx}`)?.value || 0)));
        if (val > 0) {
          paidIndicesQty[idx] = val;
          selectedCart.push({
            id: it.productId || it.id || "SPLIT-" + idx,
            productId: it.productId || it.id,
            name: it.name,
            price: Number(it.price || 0),
            cost: Number(it.cost || 0),
            qty: val
          });
        }
      });

      if (!selectedCart.length) {
        if (typeof showToast === "function") showToast("Pilih minimal 1 item untuk split bill.", "warning");
        return;
      }

      fnbState.splitPartialContext = { billId: bill.id, paidIndicesQty };
      fnbState.activeBillIdForPos = null;
      st.cart = selectedCart;
      if (typeof closeModal === "function") closeModal();
      fnbState.isAddonViewActive = false;
      if (typeof switchModule === "function") switchModule("pos");
      if (typeof showToast === "function") showToast(`Split bill Meja ${bill.table_number} siap dibayar di kasir.`, "info");
    },

    openManageBillItemsModal: function (billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill || typeof openModal !== "function") return;
      const items = bill.items_json || [];
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <h3 class="text-base font-black">🗑️ Void / Batal Item — Meja ${escapeHtml(bill.table_number)}</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>
          <p class="text-slate-400">Jika item sudah terlanjur dimasak di dapur, pilih <b>Catat Waste (5205)</b> agar HPP otomatis dijurnal ke Beban Food Waste &amp; Void Dapur.</p>
          <div class="space-y-2 max-h-64 overflow-y-auto">
            ${
              items.length === 0
                ? `<div class="p-4 text-center text-slate-400">Bill kosong.</div>`
                : items
                    .map(
                      (it, idx) => `
                  <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="font-bold">${escapeHtml(it.name)} (x${it.qty})</div>
                      <div class="text-[11px] text-amber-500">${formatRupiah(Number(it.price || 0) * Number(it.qty || 1))}</div>
                    </div>
                    <div class="flex items-center gap-1.5">
                      <button type="button" onclick="window.fnbActions.voidBillItem('${escapeHtml(bill.id)}', ${idx}, false)" class="px-2.5 py-1.5 rounded-lg bg-slate-300 dark:bg-slate-700 font-bold cursor-pointer">Batal Biasa</button>
                      <button type="button" onclick="window.fnbActions.voidBillItem('${escapeHtml(bill.id)}', ${idx}, true)" class="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white font-extrabold cursor-pointer">Catat Waste (5205)</button>
                    </div>
                  </div>
                `
                    )
                    .join("")
            }
          </div>
          <div class="flex justify-end">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Tutup</button>
          </div>
        </div>
      `,
        "max-w-lg"
      );
    },

    voidBillItem: async function (billId, itemIdx, isWaste) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill) return;
      const items = [...(bill.items_json || [])];
      const removed = items.splice(itemIdx, 1)[0];
      if (!removed) return;

      if (isWaste) {
        postVoidWasteJournal({ item: removed, tableNumber: bill.table_number, reason: "Void Dapur (Sudah Dimasak)" });
      } else {
        restoreBomIngredientsForItem(removed);
      }

      if (items.length === 0) {
        await finalizePaidOpenBill(bill.id);
        if (typeof closeModal === "function") closeModal();
        if (typeof showToast === "function") showToast(`Item terakhir di-void, Meja ${bill.table_number} dikosongkan.`, "info");
        return;
      }

      bill.items_json = items;
      bill.subtotal = items.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
      bill.grand_total = computeBillTotals(bill).grandTotal;
      bill.updated_at = new Date().toISOString();
      saveFnbLocalCache();
      await syncFnbToCloud(bill, null);
      if (typeof showToast === "function") {
        showToast(
          isWaste ? `Void ${removed.name} dicatat sebagai Beban Waste (5205).` : `Item ${removed.name} dibatalkan.`,
          "success"
        );
      }
      window.fnbActions.openManageBillItemsModal(billId);
      renderFnbTablesView();
    },

    openSaveToTableModal: function () {
      const st = getCoreAppState();
      const cart = st?.cart || [];
      if (!cart.length) {
        if (typeof showToast === "function") showToast("Keranjang kasir masih kosong!", "warning");
        return;
      }
      if (typeof openModal !== "function") return;

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <h3 class="text-base font-black">🍽️ Simpan Pesanan ke Meja (Open Bill)</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Pilih Meja</label>
              <select id="fnb-pick-table-id" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                ${fnbState.tables
                  .map(
                    (t) =>
                      `<option value="${escapeHtml(t.id)}">Meja ${escapeHtml(t.table_number)} (${escapeHtml(
                        t.area_name || ""
                      )}) — ${t.status}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div>
              <label class="block font-bold mb-1">Nama Tamu / Pemesan</label>
              <input id="fnb-pick-guest-name" type="text" placeholder="Contoh: Pak Budi / Meja 02" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Catatan Dapur (Opsional)</label>
              <input id="fnb-pick-note" type="text" placeholder="Less ice, tanpa bawang..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.commitCartToOpenBill()" class="px-4 py-2 rounded-xl bg-amber-500 text-navy-950 font-black cursor-pointer">Simpan &amp; Kirim Dapur</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    commitCartToOpenBill: async function () {
      const st = getCoreAppState();
      const cart = st?.cart || [];
      if (!cart.length) return;

      const tblId = document.getElementById("fnb-pick-table-id")?.value;
      const guestName = (document.getElementById("fnb-pick-guest-name")?.value || "Tamu Dine-In").trim();
      const note = (document.getElementById("fnb-pick-note")?.value || "").trim();
      const tbl = fnbState.tables.find((t) => t.id === tblId);
      if (!tbl) return;

      const tenant = getFnbTenantId();
      const now = new Date().toISOString();
      let bill = fnbState.openBills.find((b) => b.status === "OPEN" && b.table_number === tbl.table_number);

      const newItems = cart.map((c) => {
        const prod = (st.products || []).find((p) => String(p.id) === String(c.id || c.productId));
        return {
          productId: c.id || c.productId,
          name: c.name,
          price: Number(c.price || 0),
          cost: Number(c.cost || prod?.cost || 0),
          qty: Number(c.qty || 1),
          note,
          bomDeducted: false,
          itemDivision: resolveProductDivision(c),
          station: prod?.kdsStation || "KITCHEN"
        };
      });

      const bomRes = deductBomIngredientsForItems(newItems, `Meja ${tbl.table_number}`);
      if (bomRes.deductedCount > 0) {
        newItems.forEach((ni) => (ni.bomDeducted = true));
        syncProductsCatalogToCloud();
      }

      if (bill) {
        bill.items_json = [...(bill.items_json || []), ...newItems];
        bill.subtotal = bill.items_json.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
        bill.grand_total = computeBillTotals(bill).grandTotal;
        bill.bom_deducted = true;
        bill.updated_at = now;
      } else {
        const sub = newItems.reduce((s, x) => s + x.price * x.qty, 0);
        bill = {
          id: `BILL-${Date.now()}`,
          tenant_id: tenant,
          table_id: tbl.id,
          table_number: tbl.table_number,
          order_type: "DINE_IN",
          customer_name: guestName,
          status: "OPEN",
          items_json: newItems,
          subtotal: sub,
          tax_amount: 0,
          service_amount: 0,
          grand_total: sub,
          bom_deducted: true,
          opened_at: now,
          updated_at: now
        };
        fnbState.openBills.push(bill);
      }

      tbl.status = "TERISI";
      tbl.active_bill_id = bill.id;
      tbl.reservation_json = null;
      tbl.updated_at = now;

      const kdsTickets = createMultiStationKdsTickets({
        tenantId: tenant,
        billId: bill.id,
        tableNumber: tbl.table_number,
        orderType: "DINE_IN",
        items: newItems,
        notes: note,
        now
      });
      kdsTickets.forEach((t) => fnbState.kdsOrders.push(t));

      st.cart = [];
      saveFnbLocalCache();
      await syncFnbToCloud(bill, null);
      for (const kt of kdsTickets) {
        await syncFnbToCloud(null, kt);
      }
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") {
        showToast(
          kdsTickets.length > 0
            ? `Open Bill Meja ${tbl.table_number} tersimpan & ${kdsTickets.length} tiket dikirim ke KDS!`
            : `Open Bill Meja ${tbl.table_number} tersimpan (item ritel tidak masuk KDS).`,
          "success"
        );
      }
      rerenderPosScreen();
    },

    sendCurrentCartToKdsOnly: async function () {
      const st = getCoreAppState();
      const cart = st?.cart || [];
      if (!cart.length) {
        if (typeof showToast === "function") showToast("Keranjang kosong!", "warning");
        return;
      }
      const now = new Date().toISOString();
      const items = cart.map((c) => {
        const prod = (st.products || []).find((p) => String(p.id) === String(c.id || c.productId));
        return {
          productId: c.id || c.productId,
          name: c.name,
          price: Number(c.price || 0),
          qty: Number(c.qty || 1),
          itemDivision: resolveProductDivision(c),
          station: prod?.kdsStation || "KITCHEN"
        };
      });
      const kdsTickets = createMultiStationKdsTickets({
        tenantId: getFnbTenantId(),
        billId: fnbState.activeBillIdForPos || null,
        tableNumber: "COUNTER",
        orderType: "TAKEAWAY",
        items,
        notes: "",
        now
      });
      if (!kdsTickets.length) {
        if (typeof showToast === "function") showToast("Semua item di keranjang adalah barang ritel (tidak perlu masuk KDS).", "info");
        return;
      }
      kdsTickets.forEach((t) => fnbState.kdsOrders.push(t));
      saveFnbLocalCache();
      for (const kt of kdsTickets) {
        await syncFnbToCloud(null, kt);
      }
      updateSidebarBadges();
      if (typeof showToast === "function") {
        showToast(`${kdsTickets.length} tiket station berhasil dikirim ke KDS!`, "success");
      }
    },

    loadBillToPosCheckout: function (billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      const st = getCoreAppState();
      if (!bill || !st) return;

      const totals = computeBillTotals(bill);
      const cartItems = totals.lineDetails.map((ld) => {
        const effectivePrice = ld.qty > 0 ? Math.round(ld.net / ld.qty) : ld.unitPrice;
        return {
          id: ld.item.productId || ld.item.id || "ITEM-" + Date.now(),
          productId: ld.item.productId || ld.item.id,
          name: ld.discountRp > 0 ? `${ld.item.name} [Disc -${formatRupiah(ld.discountRp)}]` : ld.item.name,
          price: effectivePrice,
          cost: Number(ld.item.cost || 0),
          qty: ld.qty,
          bomDeducted: Boolean(ld.item.bomDeducted),
          itemDivision: ld.item.itemDivision || resolveProductDivision(ld.item)
        };
      });

      if (totals.billDiscountRp > 0) {
        cartItems.push({
          id: `BILL-DISC-${bill.id}`,
          productId: "BILL-DISCOUNT",
          name: `Diskon Bill Meja ${bill.table_number}`,
          price: -totals.billDiscountRp,
          cost: 0,
          qty: 1,
          isBillDiscountLine: true
        });
      }

      st.cart = cartItems;
      fnbState.activeBillIdForPos = bill.id;
      fnbState.splitPartialContext = null;
      fnbState.isAddonViewActive = false;
      if (typeof switchModule === "function") switchModule("pos");
      if (typeof showToast === "function") {
        showToast(`Bill Meja ${bill.table_number} dimuat ke kasir. Silakan klik Bayar.`, "info");
      }
    },

    openNewBillForTable: function (tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      fnbState.activeBillIdForPos = null;
      fnbState.isAddonViewActive = false;
      if (typeof switchModule === "function") switchModule("pos");
      if (tbl && typeof showToast === "function") {
        showToast(`Pilih menu untuk Meja ${tbl.table_number}, lalu klik "Pilih / Simpan Meja".`, "info");
      }
    },

    updateKdsStatus: async function (kdsId, nextStatus) {
      const ord = fnbState.kdsOrders.find((o) => o.id === kdsId);
      if (!ord) return;
      ord.status = nextStatus;
      if (nextStatus === "DIMASAK") ord.started_at = new Date().toISOString();
      if (nextStatus === "SELESAI") ord.completed_at = new Date().toISOString();
      saveFnbLocalCache();
      await syncFnbToCloud(null, ord);
      updateSidebarBadges();
      renderFnbKdsView();
    },

    openAddMemberModal: function () {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">👑 Daftar Member Loyalty Baru</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nama Lengkap</label>
              <input id="crm-new-name" type="text" placeholder="Contoh: Rina Wijaya" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">No. WhatsApp</label>
              <input id="crm-new-phone" type="tel" placeholder="0812xxxxxxxx" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveNewMember()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Member</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewMember: function () {
      const name = (document.getElementById("crm-new-name")?.value || "").trim();
      const phone = (document.getElementById("crm-new-phone")?.value || "").trim();
      if (!name) return;
      const st = getCoreAppState();
      ensureCrmLoyaltyStore();
      st.members.push({
        id: "MBR-" + Date.now(),
        name,
        phone,
        tier: "SILVER",
        points: 0,
        totalSpent: 0,
        visitCount: 0,
        createdAt: new Date().toISOString()
      });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderCrmMembersView();
    },

    openEditMemberModal: function (memberId) {
      const st = getCoreAppState();
      const m = (st?.members || []).find((x) => String(x.id) === String(memberId));
      if (!m || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">✏️ Edit Member Loyalty</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nama Lengkap</label>
              <input id="crm-edit-name" type="text" value="${escapeHtml(m.name)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">No. WhatsApp</label>
              <input id="crm-edit-phone" type="tel" value="${escapeHtml(m.phone || "")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Tier Member</label>
                <select id="crm-edit-tier" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <option value="SILVER" ${m.tier === "SILVER" ? "selected" : ""}>SILVER</option>
                  <option value="GOLD" ${m.tier === "GOLD" ? "selected" : ""}>GOLD</option>
                  <option value="PLATINUM" ${m.tier === "PLATINUM" ? "selected" : ""}>PLATINUM</option>
                </select>
              </div>
              <div>
                <label class="block font-bold mb-1">Saldo Poin</label>
                <input id="crm-edit-points" type="number" min="0" value="${Number(m.points || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveEditedMember('${escapeHtml(m.id)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Perubahan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveEditedMember: function (memberId) {
      const st = getCoreAppState();
      const m = (st?.members || []).find((x) => String(x.id) === String(memberId));
      if (!m) return;
      m.name = (document.getElementById("crm-edit-name")?.value || m.name).trim();
      m.phone = (document.getElementById("crm-edit-phone")?.value || "").trim();
      m.tier = document.getElementById("crm-edit-tier")?.value || "SILVER";
      m.points = Math.max(0, Number(document.getElementById("crm-edit-points")?.value || 0));
      persistCoreStateToCloud();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast("Data member berhasil diperbarui!", "success");
      renderCrmMembersView();
    },

    saveLoyaltyConfig: function () {
      const st = getCoreAppState();
      if (!st) return;
      const earnRp = Math.max(1000, Number(document.getElementById("inp-loyalty-earn-rp")?.value || 10000));
      const redeemRp = Math.max(1, Number(document.getElementById("inp-loyalty-redeem-rp")?.value || 500));
      const minPts = Math.max(1, Number(document.getElementById("inp-loyalty-min-pts")?.value || 10));
      st.loyaltyConfig = {
        earnRupiahPerPoint: earnRp,
        redeemPointValueRupiah: redeemRp,
        minRedeemPoints: minPts
      };
      persistCoreStateToCloud();
      if (typeof showToast === "function") showToast("Pengaturan konversi poin berhasil disimpan!", "success");
      renderCrmMembersView();
    },

    openPosPointRedeemModal: function () {
      const st = getCoreAppState();
      ensureCrmLoyaltyStore();
      const members = st?.members || [];
      if (!members.length) {
        if (typeof showToast === "function") showToast("Belum ada member terdaftar. Tambahkan di menu CRM Loyalty.", "warning");
        return;
      }
      const cfg = st.loyaltyConfig || { redeemPointValueRupiah: 500 };
      if (typeof openModal !== "function") return;

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">🎁 Pilih Member &amp; Tukar Poin</h3>
          <p class="text-slate-400">Nilai tukar: <b>1 Poin = ${formatRupiah(cfg.redeemPointValueRupiah)}</b></p>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Pilih Member</label>
              <select id="crm-pos-member-id" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                ${members
                  .map(
                    (m) =>
                      `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} — ${Number(
                        m.points || 0
                      )} Poin (${escapeHtml(m.phone || "-")})</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div>
              <label class="block font-bold mb-1">Jumlah Poin yang Ditukar (0 jika hanya kumpul poin)</label>
              <input id="crm-pos-redeem-pts" type="number" min="0" value="0" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.applyMemberRedeemToPos()" class="px-4 py-2 rounded-xl bg-purple-600 text-white font-extrabold cursor-pointer">Terapkan ke Kasir</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    applyMemberRedeemToPos: function () {
      const st = getCoreAppState();
      const memberId = document.getElementById("crm-pos-member-id")?.value;
      const reqPts = Math.max(0, Number(document.getElementById("crm-pos-redeem-pts")?.value || 0));
      const member = (st?.members || []).find((m) => String(m.id) === String(memberId));
      if (!member) return;

      const usablePts = Math.min(Number(member.points || 0), reqPts);
      const valPerPt = Number(st?.loyaltyConfig?.redeemPointValueRupiah || 500);
      const discountRp = usablePts * valPerPt;

      fnbState.selectedMemberId = member.id;
      fnbState.redeemPointsUsed = usablePts;

      if (discountRp > 0 && Array.isArray(st.cart)) {
        st.cart.push({
          id: "POINT-DISC-" + Date.now(),
          name: `Tukar ${usablePts} Poin (${member.name})`,
          price: -discountRp,
          cost: 0,
          qty: 1
        });
      }
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") {
        showToast(`Member ${member.name} aktif${usablePts ? ` (Potongan ${formatRupiah(discountRp)})` : ""}`, "success");
      }
      rerenderPosScreen();
    },

    openMenuMediaAndDivisionModal: function (productId) {
      const st = getCoreAppState();
      const prod = (st?.products || []).find((p) => String(p.id) === String(productId));
      if (!prod || typeof openModal !== "function") return;
      const currentDiv = resolveProductDivision(prod);
      const rawMats = Array.isArray(st?.rawMaterials) ? st.rawMaterials : [];
      const currentBom = Array.isArray(prod.bom) ? prod.bom : [];
      const currentMods = Array.isArray(prod.modifiers) ? prod.modifiers : [];
      const currentTiers = Array.isArray(prod.wholesaleTiers) ? prod.wholesaleTiers : [];

      openModal(
        `
        <div class="p-6 space-y-4 text-xs max-h-[85vh] overflow-y-auto">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <h3 class="text-base font-black">⚙️ Setup Menu: ${escapeHtml(prod.name)}</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>
          <div class="space-y-3">
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Divisi Produk (Hybrid)</label>
                <select id="menu-media-division" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold">
                  <option value="RETAIL" ${currentDiv === "RETAIL" ? "selected" : ""}>🛒 Ritel / Kemasan</option>
                  <option value="FNB" ${currentDiv === "FNB" ? "selected" : ""}>🍽️ F&amp;B / Olahan</option>
                </select>
              </div>
              <div>
                <label class="block font-bold mb-1">Stasiun KDS</label>
                <select id="menu-media-station" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold">
                  <option value="KITCHEN" ${(prod.kdsStation || "KITCHEN") === "KITCHEN" ? "selected" : ""}>Dapur (KITCHEN)</option>
                  <option value="BAR" ${prod.kdsStation === "BAR" ? "selected" : ""}>Barista (BAR)</option>
                  <option value="GRILL" ${prod.kdsStation === "GRILL" ? "selected" : ""}>Grill / Bakery</option>
                </select>
              </div>
            </div>
            <div>
              <label class="block font-bold mb-1">URL Foto Menu (Opsional)</label>
              <input id="menu-media-img" type="url" value="${escapeHtml(prod.imageUrl || "")}" placeholder="https://..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Deskripsi Menu</label>
              <input id="menu-media-desc" type="text" value="${escapeHtml(prod.description || "")}" placeholder="Espresso double shot + susu segar..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>

            <div class="p-3 rounded-xl bg-amber-500/5 border border-amber-500/30 space-y-2">
              <div class="font-black text-amber-500">☕ Modifier / Varian Tambahan (dipakai di QR Self-Order)</div>
              <p class="text-[10px] text-slate-400">Format 1 baris per pilihan: <b>Nama Pilihan|Harga Tambahan</b> (contoh: <code>Less Sugar|0</code> atau <code>Extra Shot|5000</code>)</p>
              <textarea id="menu-media-mods" rows="3" placeholder="Less Sugar|0&#10;Normal Sugar|0&#10;Extra Shot|5000&#10;Oat Milk|8000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]">${escapeHtml(
                currentMods.map((m) => `${m.name}|${Number(m.price || 0)}`).join("\n")
              )}</textarea>
            </div>

            <div class="p-3 rounded-xl bg-cyan-500/5 border border-cyan-500/30 space-y-2">
              <div class="font-black text-cyan-500">🥛 Resep Bahan Baku (BOM) — Auto-Deduct</div>
              ${
                rawMats.length === 0
                  ? `<div class="text-[11px] text-slate-400">Belum ada daftar bahan baku. Tambahkan dulu di menu <b>Stock Opname Cepat HP → Bahan Baku (Resep BOM)</b>.</div>`
                  : `<div id="menu-bom-rows" class="space-y-1.5">
                      ${currentBom
                        .map(
                          (b) => `
                        <div class="flex items-center gap-2 bom-row">
                          <select class="bom-mat-id flex-1 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                            ${rawMats
                              .map(
                                (m) =>
                                  `<option value="${escapeHtml(m.id)}" ${String(m.id) === String(b.materialId) ? "selected" : ""}>${escapeHtml(m.name)} (${escapeHtml(m.unit || "")})</option>`
                              )
                              .join("")}
                          </select>
                          <input type="number" step="0.1" min="0" value="${Number(b.qty || 0)}" class="bom-qty w-20 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-center" placeholder="Qty" />
                          <button type="button" onclick="this.parentElement.remove()" class="px-2 py-1.5 rounded-lg bg-rose-500/20 text-rose-500 font-bold cursor-pointer">✕</button>
                        </div>
                      `
                        )
                        .join("")}
                    </div>
                    <button type="button" onclick="window.fnbActions.appendBomRowInModal()" class="px-3 py-1.5 rounded-lg bg-cyan-500/20 text-cyan-500 font-extrabold cursor-pointer">+ Tambah Bahan Resep</button>`
              }
            </div>

            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70 space-y-2">
              <div class="font-black text-slate-500 dark:text-slate-300">📦 Harga Grosir / Bertingkat &amp; Multi-UoM (Opsional)</div>
              <div class="grid grid-cols-2 gap-2">
                <input id="menu-media-uom" type="text" value="${escapeHtml(prod.uom || "pcs")}" placeholder="Satuan (pcs/cup/dus)" class="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                <input id="menu-media-wholesale" type="text" value="${escapeHtml(
                  currentTiers.map((t) => `${t.minQty}:${t.price}`).join(", ")
                )}" placeholder="Grosir: 12:18000, 24:16500" class="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]" />
              </div>
            </div>

            <label class="flex items-center gap-2 font-bold">
              <input id="menu-media-bestseller" type="checkbox" ${prod.isBestSeller ? "checked" : ""} />
              Tandai sebagai Best Seller di QR Self-Order
            </label>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveMenuMediaAndDivision('${escapeHtml(prod.id)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan &amp; Sinkron Cloud</button>
          </div>
        </div>
      `,
        "max-w-lg"
      );
    },

    appendBomRowInModal: function () {
      const st = getCoreAppState();
      const rawMats = Array.isArray(st?.rawMaterials) ? st.rawMaterials : [];
      const wrap = document.getElementById("menu-bom-rows");
      if (!wrap || !rawMats.length) return;
      const div = document.createElement("div");
      div.className = "flex items-center gap-2 bom-row";
      div.innerHTML = `
        <select class="bom-mat-id flex-1 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
          ${rawMats.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${escapeHtml(m.unit || "")})</option>`).join("")}
        </select>
        <input type="number" step="0.1" min="0" value="1" class="bom-qty w-20 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-center" placeholder="Qty" />
        <button type="button" onclick="this.parentElement.remove()" class="px-2 py-1.5 rounded-lg bg-rose-500/20 text-rose-500 font-bold cursor-pointer">✕</button>
      `;
      wrap.appendChild(div);
    },

    saveMenuMediaAndDivision: async function (productId) {
      const st = getCoreAppState();
      const prod = (st?.products || []).find((p) => String(p.id) === String(productId));
      if (!prod) return;

      prod.itemDivision = document.getElementById("menu-media-division")?.value || "RETAIL";
      prod.kdsStation = document.getElementById("menu-media-station")?.value || "KITCHEN";
      prod.imageUrl = (document.getElementById("menu-media-img")?.value || "").trim();
      prod.description = (document.getElementById("menu-media-desc")?.value || "").trim();
      prod.isBestSeller = Boolean(document.getElementById("menu-media-bestseller")?.checked);
      prod.uom = (document.getElementById("menu-media-uom")?.value || "pcs").trim();

      const modsRaw = (document.getElementById("menu-media-mods")?.value || "").trim();
      prod.modifiers = modsRaw
        ? modsRaw
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
              const parts = line.split("|");
              return { name: (parts[0] || "").trim(), price: Math.max(0, Number(parts[1] || 0)) };
            })
            .filter((m) => m.name)
        : [];

      const wsRaw = (document.getElementById("menu-media-wholesale")?.value || "").trim();
      prod.wholesaleTiers = wsRaw
        ? wsRaw
            .split(",")
            .map((seg) => seg.trim().split(":"))
            .filter((p) => p.length === 2 && Number(p[0]) > 1 && Number(p[1]) > 0)
            .map((p) => ({ minQty: Number(p[0]), price: Number(p[1]) }))
        : [];

      const bomRows = document.querySelectorAll("#menu-bom-rows .bom-row");
      if (bomRows.length > 0 || document.getElementById("menu-bom-rows")) {
        const rawMats = Array.isArray(st?.rawMaterials) ? st.rawMaterials : [];
        prod.bom = Array.from(bomRows)
          .map((row) => {
            const matId = row.querySelector(".bom-mat-id")?.value;
            const qty = Number(row.querySelector(".bom-qty")?.value || 0);
            const mat = rawMats.find((m) => String(m.id) === String(matId));
            return matId && qty > 0 ? { materialId: matId, name: mat?.name || "", unit: mat?.unit || "", qty } : null;
          })
          .filter(Boolean);
      }

      persistCoreStateToCloud();
      const syncRes = await syncProductsCatalogToCloud();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") {
        showToast(
          syncRes.ok
            ? "Pengaturan menu, modifier & BOM tersimpan & tersinkron ke Cloud!"
            : "Menu tersimpan lokal (tabel artur_products belum siap di Supabase).",
          syncRes.ok ? "success" : "info"
        );
      }
      rerenderPosScreen();
    },

    syncProductsCatalogNow: async function () {
      const res = await syncProductsCatalogToCloud();
      if (typeof showToast === "function") {
        if (res.ok) showToast(`Berhasil sinkron ${res.count} menu ke Supabase (QR Self-Order siap!).`, "success");
        else showToast(`Gagal sinkron katalog: ${res.reason}`, "warning");
      }
    },

    openAddVoucherModal: function () {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">🎟️ Buat Kode Voucher Baru</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Kode Voucher (Huruf Kapital)</label>
              <input id="vch-code" type="text" placeholder="DISKON10 / HEMAT20K" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono uppercase" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Tipe Diskon</label>
                <select id="vch-type" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <option value="FIXED">Nominal (Rp)</option>
                  <option value="PERCENT">Persentase (%)</option>
                </select>
              </div>
              <div>
                <label class="block font-bold mb-1">Nilai Diskon (Rp / %)</label>
                <input id="vch-amount" type="number" min="1" value="15000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Maks. Potongan Rp (0=tanpa batas)</label>
                <input id="vch-max" type="number" min="0" value="0" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block font-bold mb-1">Min. Belanja (Rp)</label>
                <input id="vch-min" type="number" min="0" value="0" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Kuota Pemakaian (kali)</label>
                <input id="vch-quota" type="number" min="1" value="1" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block font-bold mb-1">Berlaku Sampai (Opsional)</label>
                <input id="vch-valid-until" type="date" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              </div>
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveNewVoucher()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">Simpan Voucher</button>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    saveNewVoucher: function () {
      const code = (document.getElementById("vch-code")?.value || "").trim().toUpperCase();
      const discountType = document.getElementById("vch-type")?.value || "FIXED";
      const val = Number(document.getElementById("vch-amount")?.value || 0);
      const maxDiscount = Math.max(0, Number(document.getElementById("vch-max")?.value || 0));
      const minPurchase = Math.max(0, Number(document.getElementById("vch-min")?.value || 0));
      const quota = Math.max(1, Number(document.getElementById("vch-quota")?.value || 1));
      const validUntil = (document.getElementById("vch-valid-until")?.value || "").trim();
      if (!code || val <= 0) return;

      const st = getCoreAppState();
      ensureCrmLoyaltyStore();
      st.vouchers.unshift({
        id: "VCH-" + Date.now(),
        code,
        discountType,
        discountValue: val,
        discountAmount: val,
        maxDiscount,
        minPurchase,
        quota,
        usedCount: 0,
        used: false,
        validUntil,
        createdAt: new Date().toISOString()
      });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
    },

    openEditVoucherModal: function (voucherId) {
      const st = getCoreAppState();
      const v = (st?.vouchers || []).find((x) => String(x.id) === String(voucherId));
      if (!v || typeof openModal !== "function") return;
      const quota = getVoucherQuota(v);
      const usedCnt = getVoucherUsedCount(v);
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">✏️ Edit Voucher</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Kode Voucher</label>
              <input id="vch-edit-code" type="text" value="${escapeHtml(v.code)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono uppercase" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Tipe Diskon</label>
                <select id="vch-edit-type" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <option value="FIXED" ${(v.discountType || "FIXED") === "FIXED" ? "selected" : ""}>Nominal (Rp)</option>
                  <option value="PERCENT" ${v.discountType === "PERCENT" ? "selected" : ""}>Persentase (%)</option>
                </select>
              </div>
              <div>
                <label class="block font-bold mb-1">Nilai Diskon</label>
                <input id="vch-edit-amount" type="number" min="1" value="${Number(v.discountValue ?? v.discountAmount ?? 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Maks. Potongan (Rp)</label>
                <input id="vch-edit-max" type="number" min="0" value="${Number(v.maxDiscount || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block font-bold mb-1">Min. Belanja (Rp)</label>
                <input id="vch-edit-min" type="number" min="0" value="${Number(v.minPurchase || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Kuota Pakai (Total)</label>
                <input id="vch-edit-quota" type="number" min="1" value="${quota}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block font-bold mb-1">Sudah Dipakai</label>
                <input id="vch-edit-usedcount" type="number" min="0" value="${usedCnt}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div>
              <label class="block font-bold mb-1">Berlaku Sampai (Kosongkan = Tanpa Batas)</label>
              <input id="vch-edit-valid-until" type="date" value="${escapeHtml(v.validUntil || "")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveEditedVoucher('${escapeHtml(v.id)}')" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">Simpan Perubahan</button>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    saveEditedVoucher: function (voucherId) {
      const st = getCoreAppState();
      const v = (st?.vouchers || []).find((x) => String(x.id) === String(voucherId));
      if (!v) return;
      const code = (document.getElementById("vch-edit-code")?.value || "").trim().toUpperCase();
      const val = Number(document.getElementById("vch-edit-amount")?.value || 0);
      if (!code || val <= 0) return;
      v.code = code;
      v.discountType = document.getElementById("vch-edit-type")?.value || "FIXED";
      v.discountValue = val;
      v.discountAmount = val;
      v.maxDiscount = Math.max(0, Number(document.getElementById("vch-edit-max")?.value || 0));
      v.minPurchase = Math.max(0, Number(document.getElementById("vch-edit-min")?.value || 0));
      v.quota = Math.max(1, Number(document.getElementById("vch-edit-quota")?.value || 1));
      v.usedCount = Math.max(0, Number(document.getElementById("vch-edit-usedcount")?.value || 0));
      v.used = v.usedCount >= v.quota;
      v.validUntil = (document.getElementById("vch-edit-valid-until")?.value || "").trim();
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast("Voucher berhasil diperbarui!", "success");
      renderVouchersAndBundlesView();
    },

    confirmDeleteVoucher: function (voucherId) {
      const st = getCoreAppState();
      const v = (st?.vouchers || []).find((x) => String(x.id) === String(voucherId));
      if (!v || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black text-rose-500">🗑️ Hapus Voucher?</h3>
          <p>Voucher <b class="font-mono">${escapeHtml(v.code)}</b> akan dihapus permanen.</p>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.deleteVoucher('${escapeHtml(v.id)}')" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">Ya, Hapus</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    deleteVoucher: function (voucherId) {
      const st = getCoreAppState();
      if (!st) return;
      st.vouchers = (st.vouchers || []).filter((x) => String(x.id) !== String(voucherId));
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast("Voucher telah dihapus.", "info");
      renderVouchersAndBundlesView();
    },

    openAddBundleModal: function () {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">🍱 Buat Paket Bundling / Combo</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nama Paket Combo</label>
              <input id="bnd-name" type="text" placeholder="Contoh: Paket Sarapan (Kopi + Roti)" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Isi Paket (Deskripsi)</label>
              <input id="bnd-desc" type="text" placeholder="1x Kopi Susu + 1x Croissant" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Harga Paket (Rp)</label>
              <input id="bnd-price" type="number" min="1000" value="35000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="block font-bold mb-1">Berlaku Sampai (Opsional)</label>
              <input id="bnd-valid-until" type="date" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveNewBundle()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Paket</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewBundle: function () {
      const name = (document.getElementById("bnd-name")?.value || "").trim();
      const itemsDesc = (document.getElementById("bnd-desc")?.value || "").trim();
      const price = Number(document.getElementById("bnd-price")?.value || 0);
      const validUntil = (document.getElementById("bnd-valid-until")?.value || "").trim();
      if (!name || price <= 0) return;

      const st = getCoreAppState();
      ensureCrmLoyaltyStore();
      st.comboBundles.unshift({
        id: "BND-" + Date.now(),
        name,
        itemsDesc,
        price,
        validUntil,
        createdAt: new Date().toISOString()
      });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
    },

    openEditBundleModal: function (bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => String(x.id) === String(bundleId));
      if (!b || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">✏️ Edit Paket Combo</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nama Paket Combo</label>
              <input id="bnd-edit-name" type="text" value="${escapeHtml(b.name)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Isi Paket (Deskripsi)</label>
              <input id="bnd-edit-desc" type="text" value="${escapeHtml(b.itemsDesc || "")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Harga Paket (Rp)</label>
              <input id="bnd-edit-price" type="number" min="1000" value="${Number(b.price || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="block font-bold mb-1">Berlaku Sampai (Kosongkan = Tanpa Batas)</label>
              <input id="bnd-edit-valid-until" type="date" value="${escapeHtml(b.validUntil || "")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveEditedBundle('${escapeHtml(b.id)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Perubahan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveEditedBundle: function (bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => String(x.id) === String(bundleId));
      if (!b) return;
      const name = (document.getElementById("bnd-edit-name")?.value || "").trim();
      const price = Number(document.getElementById("bnd-edit-price")?.value || 0);
      if (!name || price <= 0) return;
      b.name = name;
      b.itemsDesc = (document.getElementById("bnd-edit-desc")?.value || "").trim();
      b.price = price;
      b.validUntil = (document.getElementById("bnd-edit-valid-until")?.value || "").trim();
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast("Paket combo berhasil diperbarui!", "success");
      renderVouchersAndBundlesView();
    },

    confirmDeleteBundle: function (bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => String(x.id) === String(bundleId));
      if (!b || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black text-rose-500">🗑️ Hapus Paket Combo?</h3>
          <p>Paket <b>${escapeHtml(b.name)}</b> akan dihapus permanen.</p>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.deleteBundle('${escapeHtml(b.id)}')" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">Ya, Hapus</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    deleteBundle: function (bundleId) {
      const st = getCoreAppState();
      if (!st) return;
      st.comboBundles = (st.comboBundles || []).filter((x) => String(x.id) !== String(bundleId));
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast("Paket combo telah dihapus.", "info");
      renderVouchersAndBundlesView();
    },

    addBundleToPosCart: function (bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => String(x.id) === String(bundleId));
      if (!b || !st) return;
      if (isPromoExpired(b.validUntil)) {
        if (typeof showToast === "function") {
          showToast(`Paket "${b.name}" sudah kadaluarsa (${formatPromoDate(b.validUntil)}).`, "warning");
        }
        return;
      }
      if (!Array.isArray(st.cart)) st.cart = [];
      st.cart.push({
        id: b.id,
        productId: b.id,
        name: `[COMBO] ${b.name}`,
        price: Number(b.price || 0),
        cost: 0,
        qty: 1,
        itemDivision: "FNB"
      });
      fnbState.isAddonViewActive = false;
      if (typeof switchModule === "function") switchModule("pos");
      if (typeof showToast === "function") showToast(`${b.name} dimasukkan ke kasir!`, "success");
    },

    openApplyVoucherModal: function () {
      const st = getCoreAppState();
      ensureCrmLoyaltyStore();
      if (typeof openModal !== "function") return;
      const subtotalNow = (st?.cart || []).reduce(
        (s, x) => (Number(x.price || 0) > 0 ? s + Number(x.price || 0) * Number(x.qty || 1) : s),
        0
      );
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">🎟️ Gunakan Kode Voucher / Promo</h3>
          <div class="text-[11px] text-slate-400">Subtotal keranjang saat ini: <b class="text-amber-500">${formatRupiah(subtotalNow)}</b></div>
          <div>
            <label class="block font-bold mb-1">Masukkan Kode Voucher</label>
            <input id="pos-apply-vch-code" type="text" placeholder="Contoh: DISKON10" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono uppercase" />
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.applyVoucherToCart()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">Gunakan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    applyVoucherToCart: function () {
      const st = getCoreAppState();
      const code = (document.getElementById("pos-apply-vch-code")?.value || "").trim().toUpperCase();
      const v = (st?.vouchers || []).find((x) => String(x.code).toUpperCase() === code);
      if (!v) {
        if (typeof showToast === "function") showToast("Kode voucher tidak ditemukan.", "warning");
        return;
      }
      if (isVoucherExhausted(v)) {
        if (typeof showToast === "function") {
          showToast(`Kuota voucher ${v.code} sudah habis (${getVoucherUsedCount(v)}/${getVoucherQuota(v)}).`, "warning");
        }
        return;
      }
      if (isPromoExpired(v.validUntil)) {
        if (typeof showToast === "function") {
          showToast(`Voucher ${v.code} sudah kadaluarsa (${formatPromoDate(v.validUntil)}).`, "warning");
        }
        return;
      }
      const subtotal = (st.cart || []).reduce(
        (s, x) => (Number(x.price || 0) > 0 ? s + Number(x.price || 0) * Number(x.qty || 1) : s),
        0
      );
      if (Number(v.minPurchase || 0) > 0 && subtotal < Number(v.minPurchase || 0)) {
        if (typeof showToast === "function") {
          showToast(`Minimal belanja ${formatRupiah(v.minPurchase)} untuk memakai voucher ${v.code}.`, "warning");
        }
        return;
      }
      const discRp = computeVoucherDiscount(v, subtotal);
      if (discRp <= 0) {
        if (typeof showToast === "function") showToast("Tambahkan produk dulu ke keranjang sebelum memakai voucher.", "warning");
        return;
      }

      if (!Array.isArray(st.cart)) st.cart = [];
      st.cart.push({
        id: "VCH-DISC-" + v.id,
        name: `Voucher ${v.code}`,
        price: -discRp,
        cost: 0,
        qty: 1,
        isVoucherLine: true,
        voucherId: v.id
      });
      v.usedCount = getVoucherUsedCount(v) + 1;
      v.used = v.usedCount >= getVoucherQuota(v);
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast(`Voucher ${v.code} diterapkan (-${formatRupiah(discRp)})!`, "success");
      rerenderPosScreen();
    },

    onOpnameProductChange: function () {
      const st = getCoreAppState();
      const prodId = document.getElementById("opname-prod-id")?.value;
      const prod = (st?.products || []).find((p) => String(p.id) === String(prodId));
      const info = document.getElementById("opname-selected-info");
      if (info && prod) {
        info.innerHTML = `
          <div>
            <div class="font-black text-sm">${escapeHtml(prod.name)}</div>
            <div class="text-[11px] text-slate-400 font-mono">Barcode/SKU: ${escapeHtml(prod.barcode || prod.sku || prod.id)}</div>
          </div>
          <div class="text-right">
            <div class="text-[10px] text-slate-400 uppercase font-bold">Stok Sistem</div>
            <div class="text-lg font-black text-cyan-500">${Number(prod.stock || 0)}</div>
          </div>
        `;
      }
      window.fnbActions.previewOpnameDiff();
    },

    previewOpnameDiff: function () {
      const st = getCoreAppState();
      const prodId = document.getElementById("opname-prod-id")?.value;
      const rawVal = document.getElementById("opname-actual-qty")?.value;
      const el = document.getElementById("opname-diff-preview");
      if (!el) return;
      if (rawVal === "" || rawVal === undefined) {
        el.textContent = "";
        return;
      }
      const prod = (st?.products || []).find((p) => String(p.id) === String(prodId));
      if (!prod) return;
      const diff = Number(rawVal) - Number(prod.stock || 0);
      el.textContent = `(Selisih: ${diff > 0 ? "+" : ""}${diff})`;
      el.className = `ml-1 font-mono text-[10px] font-black ${diff < 0 ? "text-rose-500" : diff > 0 ? "text-emerald-500" : "text-slate-400"}`;
    },

    scanOpnameBarcode: function (explicitCode) {
      const st = getCoreAppState();
      const rawInput = explicitCode !== undefined ? explicitCode : document.getElementById("opname-barcode-input")?.value || "";
      const code = String(rawInput).trim().toLowerCase();
      if (!code) return;
      const products = st?.products || [];
      const found = products.find(
        (p) =>
          String(p.barcode || "").trim().toLowerCase() === code ||
          String(p.sku || "").trim().toLowerCase() === code ||
          String(p.id || "").trim().toLowerCase() === code
      );
      if (!found) {
        if (typeof showToast === "function") showToast(`Produk dengan barcode/SKU "${rawInput}" tidak ditemukan.`, "warning");
        return;
      }
      const sel = document.getElementById("opname-prod-id");
      if (sel) sel.value = String(found.id);
      const inpBar = document.getElementById("opname-barcode-input");
      if (inpBar) inpBar.value = String(found.barcode || found.sku || found.id);
      window.fnbActions.onOpnameProductChange();
      const qtyInp = document.getElementById("opname-actual-qty");
      if (qtyInp) {
        qtyInp.value = "";
        qtyInp.focus();
      }
      if (typeof showToast === "function") {
        showToast(`Ditemukan: ${found.name} (Stok Sistem: ${Number(found.stock || 0)})`, "success");
      }
    },

    openOpnameCameraScanner: function () {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs text-center">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <h3 class="text-base font-black">📷 Scan Barcode Produk via Kamera</h3>
            <button type="button" onclick="window.fnbActions.stopOpnameCamera(); closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>
          <div id="opname-cam-status" class="text-[11px] text-slate-400">Arahkan kamera ke barcode produk...</div>
          <div class="relative rounded-2xl overflow-hidden bg-slate-900 border border-slate-700 aspect-[4/3] max-w-xs mx-auto">
            <video id="opname-cam-video" autoplay playsinline class="w-full h-full object-cover"></video>
            <div class="absolute inset-x-6 top-1/2 -translate-y-1/2 h-0.5 bg-cyan-400/80 shadow-[0_0_12px_rgba(34,211,238,0.9)]"></div>
          </div>
          <button type="button" onclick="window.fnbActions.stopOpnameCamera(); closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Tutup Kamera</button>
        </div>
      `,
        "max-w-sm"
      );

      setTimeout(async () => {
        const video = document.getElementById("opname-cam-video");
        const statusEl = document.getElementById("opname-cam-status");
        if (!navigator.mediaDevices?.getUserMedia || !video) {
          if (statusEl) statusEl.textContent = "Kamera tidak didukung di browser ini. Gunakan kolom input scanner/manual.";
          return;
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } }
          });
          video.srcObject = stream;
          fnbState._opnameStream = stream;

          if ("BarcodeDetector" in window) {
            const detector = new window.BarcodeDetector({
              formats: ["ean_13", "ean_8", "code_128", "code_39", "qr_code", "upc_a", "upc_e"]
            });
            fnbState._opnameScanTimer = setInterval(async () => {
              if (!video || video.readyState < 2) return;
              try {
                const codes = await detector.detect(video);
                if (codes && codes.length > 0 && codes[0].rawValue) {
                  const rawCode = codes[0].rawValue;
                  window.fnbActions.stopOpnameCamera();
                  if (typeof closeModal === "function") closeModal();
                  window.fnbActions.scanOpnameBarcode(rawCode);
                }
              } catch (err) {}
            }, 350);
          } else {
            if (statusEl) {
              statusEl.textContent =
                "Browser ini belum mendukung auto-deteksi BarcodeDetector. Gunakan scanner Bluetooth/USB atau Chrome Android terbaru.";
            }
          }
        } catch (err) {
          if (statusEl) statusEl.textContent = "Izin kamera ditolak atau tidak tersedia.";
        }
      }, 200);
    },

    stopOpnameCamera: function () {
      if (fnbState._opnameScanTimer) {
        clearInterval(fnbState._opnameScanTimer);
        fnbState._opnameScanTimer = null;
      }
      if (fnbState._opnameStream) {
        fnbState._opnameStream.getTracks().forEach((t) => t.stop());
        fnbState._opnameStream = null;
      }
    },

    submitQuickStockOpname: function () {
      const st = getCoreAppState();
      const prodId = document.getElementById("opname-prod-id")?.value;
      const actualRaw = document.getElementById("opname-actual-qty")?.value;
      if (actualRaw === "" || actualRaw === undefined) return;
      const actualQty = Number(actualRaw);
      const prod = (st?.products || []).find((p) => String(p.id) === String(prodId));
      if (!prod) return;

      const systemQty = Number(prod.stock || 0);
      const diff = actualQty - systemQty;
      prod.stock = actualQty;

      ensureCrmLoyaltyStore();
      st.stockOpnameLogs.unshift({
        id: "OPN-" + Date.now(),
        date: new Date().toISOString(),
        productId: prod.id,
        productName: prod.name,
        systemQty,
        actualQty,
        diff
      });

      if (diff !== 0) {
        postStockOpnameAdjustmentJournal({ product: prod, diffQty: diff, division: resolveProductDivision(prod) });
      }
      persistCoreStateToCloud();
      syncProductsCatalogToCloud();
      updateSidebarBadges();
      if (typeof showToast === "function") showToast(`Opname tersimpan! Selisih ${diff > 0 ? "+" : ""}${diff} sudah dijurnal otomatis.`, "success");
      renderQuickStockOpnameView();
    },

    openSelfieAttendanceModal: function (type) {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs text-center">
          <h3 class="text-base font-black">${type === "CLOCK_IN" ? "🟢 Absen Masuk (Clock-In)" : "🔴 Absen Pulang (Clock-Out)"}</h3>
          <input id="att-staff-name" type="text" placeholder="Nama Kasir / Staf" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
          <div class="relative rounded-2xl overflow-hidden bg-slate-900 border border-slate-700 aspect-video max-w-xs mx-auto">
            <video id="att-video" autoplay playsinline class="w-full h-full object-cover"></video>
            <canvas id="att-canvas" class="hidden"></canvas>
          </div>
          <div class="text-[10px] text-slate-400">Izinkan akses kamera untuk mengambil foto selfie verifikasi.</div>
          <div class="flex justify-center gap-2">
            <button type="button" onclick="window.fnbActions.stopAttendanceCamera(); closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.captureAndSaveAttendance('${type}')" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-black cursor-pointer">📸 Ambil Foto &amp; Simpan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );

      setTimeout(async () => {
        const video = document.getElementById("att-video");
        if (navigator.mediaDevices?.getUserMedia && video) {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
            video.srcObject = stream;
            window._attStream = stream;
          } catch (e) {}
        }
      }, 200);
    },

    stopAttendanceCamera: function () {
      if (window._attStream) {
        window._attStream.getTracks().forEach((t) => t.stop());
        window._attStream = null;
      }
    },

    captureAndSaveAttendance: function (type) {
      const name = (document.getElementById("att-staff-name")?.value || "Kasir").trim();
      const video = document.getElementById("att-video");
      const canvas = document.getElementById("att-canvas");
      let photoData = "";
      if (video && canvas && video.videoWidth > 0) {
        canvas.width = 240;
        canvas.height = 180;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        photoData = canvas.toDataURL("image/jpeg", 0.65);
      }
      window.fnbActions.stopAttendanceCamera();

      const st = getCoreAppState();
      ensureCrmLoyaltyStore();
      st.attendanceLogs.unshift({
        id: "ATT-" + Date.now(),
        staffName: name,
        type,
        photo: photoData,
        time: new Date().toISOString()
      });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast(`Absensi ${type} atas nama ${name} berhasil dicatat!`, "success");
      renderStaffAttendanceView();
    },

    printProductBarcodeLabel: function (productId) {
      const st = getCoreAppState();
      const prod = (st?.products || []).find((p) => String(p.id) === String(productId));
      if (!prod) return;
      const code = prod.sku || prod.barcode || prod.id;
      const win = window.open("", "_blank", "width=420,height=320");
      if (!win) return;
      win.document.write(`
        <html>
          <head>
            <title>Label Rak - ${escapeHtml(prod.name)}</title>
            <style>
              body { font-family: system-ui, sans-serif; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; }
              .label { width:260px; border:2px dashed #0f172a; padding:14px; text-align:center; border-radius:10px; }
              .name { font-size:14px; font-weight:800; margin-bottom:4px; }
              .price { font-size:20px; font-weight:900; margin:6px 0; }
              .code { font-family:monospace; font-size:12px; letter-spacing:2px; border-top:1px solid #cbd5e1; padding-top:6px; }
            </style>
          </head>
          <body>
            <div class="label">
              <div style="font-size:10px; color:#64748b;">${escapeHtml(st?.config?.storeName || "ARTUR POS")}</div>
              <div class="name">${escapeHtml(prod.name)}</div>
              <div class="price">${formatRupiah(prod.price)}</div>
              <div class="code">||| ${escapeHtml(code)} |||</div>
            </div>
            <script>setTimeout(()=>window.print(), 300);<\/script>
          </body>
        </html>
      `);
      win.document.close();
    },

    openTableQrModal: function (tableNumber) {
      const tenant = getFnbTenantId();
      const baseUrl = window.location.origin + window.location.pathname;
      const qrUrl = `${baseUrl}?qr_table=${encodeURIComponent(tableNumber)}&tenant=${encodeURIComponent(tenant)}`;
      const qrImg = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(qrUrl)}`;
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 text-center space-y-4 text-xs">
          <h3 class="text-base font-black">📱 QR Code Self-Order — Meja ${escapeHtml(tableNumber)}</h3>
          <div class="inline-block p-3 bg-white rounded-2xl border border-slate-200 shadow">
            <img src="${qrImg}" alt="QR Meja ${escapeHtml(tableNumber)}" class="w-48 h-48 mx-auto" />
          </div>
          <p class="text-[11px] text-slate-400 break-all">${escapeHtml(qrUrl)}</p>
          <div class="flex justify-center gap-2">
            <a href="${qrUrl}" target="_blank" rel="noopener" class="px-4 py-2 rounded-xl bg-cyan-600 text-white font-extrabold">Buka Preview Menu</a>
            <button type="button" onclick="window.print()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">🖨️ Cetak QR</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    // ---- Pre-Bill, Checker Dapur & Diskon Item/Bill ----
    openPreBillModal: function (billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill || typeof openModal !== "function") return;
      fnbState.activePreBillId = billId;
      const totals = computeBillTotals(bill);

      openModal(
        `
        <div class="p-6 space-y-4 text-xs max-h-[85vh] overflow-y-auto">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <h3 class="text-base font-black">🧾 Pre-Bill &amp; Diskon — Meja ${escapeHtml(bill.table_number)}</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>

          <div class="space-y-2">
            <div class="font-black text-[11px] uppercase text-slate-400">Diskon Per Item</div>
            ${totals.lineDetails
              .map(
                (ld, idx) => `
              <div class="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="font-bold truncate">${escapeHtml(ld.item.name)} (x${ld.qty})</div>
                  <div class="text-[11px] text-amber-500">${formatRupiah(ld.gross)}${ld.discountRp > 0 ? ` → Disc -${formatRupiah(ld.discountRp)}` : ""}</div>
                </div>
                <div class="flex items-center gap-1.5">
                  <select id="pb-item-dtype-${idx}" class="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]">
                    <option value="NONE" ${ld.discountType === "NONE" ? "selected" : ""}>Tanpa</option>
                    <option value="PERCENT" ${ld.discountType === "PERCENT" ? "selected" : ""}>%</option>
                    <option value="FIXED" ${ld.discountType === "FIXED" ? "selected" : ""}>Rp</option>
                  </select>
                  <input id="pb-item-dval-${idx}" type="number" min="0" value="${Number(ld.discountValue || 0)}" class="w-20 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]" />
                </div>
              </div>
            `
              )
              .join("")}
          </div>

          <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 space-y-2.5">
            <div class="font-black text-[11px] uppercase text-slate-400">Diskon Bill, Service &amp; Pajak (PB1/PPN)</div>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
              <div>
                <label class="block text-[10px] font-bold mb-1">Tipe Disc Bill</label>
                <select id="pb-bill-dtype" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <option value="NONE" ${totals.billDiscountType === "NONE" ? "selected" : ""}>Tanpa</option>
                  <option value="PERCENT" ${totals.billDiscountType === "PERCENT" ? "selected" : ""}>Persen (%)</option>
                  <option value="FIXED" ${totals.billDiscountType === "FIXED" ? "selected" : ""}>Nominal (Rp)</option>
                </select>
              </div>
              <div>
                <label class="block text-[10px] font-bold mb-1">Nilai Disc Bill</label>
                <input id="pb-bill-dval" type="number" min="0" value="${Number(totals.billDiscountValue || 0)}" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block text-[10px] font-bold mb-1">Service (%)</label>
                <input id="pb-bill-service" type="number" min="0" step="0.5" value="${Number(totals.servicePct || 0)}" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block text-[10px] font-bold mb-1">Pajak PB1/PPN (%)</label>
                <input id="pb-bill-tax" type="number" min="0" step="0.5" value="${Number(totals.taxPct || 0)}" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
          </div>

          <div class="p-3 rounded-xl bg-navy-900 text-white space-y-1 text-xs">
            <div class="flex justify-between"><span>Subtotal Kotor</span><span class="font-mono">${formatRupiah(totals.grossItems)}</span></div>
            ${totals.totalItemDiscount > 0 ? `<div class="flex justify-between text-amber-400"><span>Diskon Item</span><span class="font-mono">-${formatRupiah(totals.totalItemDiscount)}</span></div>` : ""}
            ${totals.billDiscountRp > 0 ? `<div class="flex justify-between text-amber-400"><span>Diskon Bill</span><span class="font-mono">-${formatRupiah(totals.billDiscountRp)}</span></div>` : ""}
            ${totals.serviceRp > 0 ? `<div class="flex justify-between"><span>Service (${totals.servicePct}%)</span><span class="font-mono">${formatRupiah(totals.serviceRp)}</span></div>` : ""}
            ${totals.taxRp > 0 ? `<div class="flex justify-between"><span>Pajak (${totals.taxPct}%)</span><span class="font-mono">${formatRupiah(totals.taxRp)}</span></div>` : ""}
            <div class="flex justify-between font-black text-sm text-cyanbrand-400 border-t border-slate-700 pt-1.5"><span>TOTAL BILL</span><span class="font-mono">${formatRupiah(totals.grandTotal)}</span></div>
          </div>

          <div class="flex flex-wrap justify-end gap-2">
            <button type="button" onclick="window.fnbActions.printKitchenChecker('${escapeHtml(bill.id)}')" class="px-3.5 py-2 rounded-xl bg-amber-500/20 text-amber-500 font-extrabold cursor-pointer">👨‍🍳 Cetak Checker</button>
            <button type="button" onclick="window.fnbActions.printPreBillReceipt('${escapeHtml(bill.id)}')" class="px-3.5 py-2 rounded-xl bg-teal-600 text-white font-extrabold cursor-pointer">🖨️ Cetak Pre-Bill</button>
            <button type="button" onclick="window.fnbActions.saveBillDiscountsAndCharges('${escapeHtml(bill.id)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Diskon</button>
          </div>
        </div>
      `,
        "max-w-lg"
      );
    },

    saveBillDiscountsAndCharges: async function (billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill) return;
      (bill.items_json || []).forEach((it, idx) => {
        const dt = document.getElementById(`pb-item-dtype-${idx}`)?.value || "NONE";
        const dv = Math.max(0, Number(document.getElementById(`pb-item-dval-${idx}`)?.value || 0));
        it.discountType = dt;
        it.discountValue = dt === "NONE" ? 0 : dv;
      });
      bill.discount_type = document.getElementById("pb-bill-dtype")?.value || "NONE";
      bill.discount_value = bill.discount_type === "NONE" ? 0 : Math.max(0, Number(document.getElementById("pb-bill-dval")?.value || 0));
      bill.service_pct = Math.max(0, Number(document.getElementById("pb-bill-service")?.value || 0));
      bill.tax_pct = Math.max(0, Number(document.getElementById("pb-bill-tax")?.value || 0));

      const totals = computeBillTotals(bill);
      bill.subtotal = totals.subtotalAfterItemDisc;
      bill.service_amount = totals.serviceRp;
      bill.tax_amount = totals.taxRp;
      bill.grand_total = totals.grandTotal;
      bill.updated_at = new Date().toISOString();

      saveFnbLocalCache();
      await syncFnbToCloud(bill, null);
      if (typeof showToast === "function") showToast("Diskon, service & pajak bill berhasil disimpan!", "success");
      window.fnbActions.openPreBillModal(billId);
      renderFnbTablesView();
    },

    printPreBillReceipt: function (billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill) return;
      const st = getCoreAppState();
      const storeName = st?.config?.storeName || "ARTUR POS";
      const totals = computeBillTotals(bill);
      const win = window.open("", "_blank", "width=360,height=560");
      if (!win) return;
      win.document.write(`
        <html>
          <head>
            <title>Pre-Bill Meja ${escapeHtml(bill.table_number)}</title>
            <style>
              body { font-family: monospace; width: 280px; margin: 12px auto; font-size: 12px; color:#000; }
              .center { text-align:center; }
              .row { display:flex; justify-content:space-between; margin:3px 0; }
              hr { border:none; border-top:1px dashed #000; margin:8px 0; }
            </style>
          </head>
          <body>
            <div class="center"><b>${escapeHtml(storeName)}</b><br/>*** BILL SEMENTARA (PRE-BILL) ***</div>
            <hr/>
            <div>Meja: <b>${escapeHtml(bill.table_number)}</b> | Tamu: ${escapeHtml(bill.customer_name || "Tamu")}</div>
            <div>Waktu: ${new Date().toLocaleString("id-ID")}</div>
            <hr/>
            ${totals.lineDetails
              .map(
                (ld) => `
              <div>${escapeHtml(ld.item.name)}</div>
              <div class="row"><span>${ld.qty} x ${formatRupiah(ld.unitPrice)}</span><span>${formatRupiah(ld.gross)}</span></div>
              ${ld.discountRp > 0 ? `<div class="row"><span>  Disc Item</span><span>-${formatRupiah(ld.discountRp)}</span></div>` : ""}
            `
              )
              .join("")}
            <hr/>
            <div class="row"><span>Subtotal</span><span>${formatRupiah(totals.subtotalAfterItemDisc)}</span></div>
            ${totals.billDiscountRp > 0 ? `<div class="row"><span>Diskon Bill</span><span>-${formatRupiah(totals.billDiscountRp)}</span></div>` : ""}
            ${totals.serviceRp > 0 ? `<div class="row"><span>Service (${totals.servicePct}%)</span><span>${formatRupiah(totals.serviceRp)}</span></div>` : ""}
            ${totals.taxRp > 0 ? `<div class="row"><span>Pajak (${totals.taxPct}%)</span><span>${formatRupiah(totals.taxRp)}</span></div>` : ""}
            <hr/>
            <div class="row" style="font-size:14px;"><b>TOTAL</b><b>${formatRupiah(totals.grandTotal)}</b></div>
            <hr/>
            <div class="center">Ini bukan bukti pembayaran sah.<br/>Terima kasih!</div>
            <script>setTimeout(()=>window.print(), 300);<\/script>
          </body>
        </html>
      `);
      win.document.close();
    },

    printKitchenChecker: function (billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill) return;
      const win = window.open("", "_blank", "width=340,height=480");
      if (!win) return;
      win.document.write(`
        <html>
          <head>
            <title>Checker Meja ${escapeHtml(bill.table_number)}</title>
            <style>
              body { font-family: monospace; width: 270px; margin: 12px auto; font-size: 13px; color:#000; }
              .center { text-align:center; }
              hr { border:none; border-top:1px dashed #000; margin:8px 0; }
              .item { margin:6px 0; font-weight:bold; }
            </style>
          </head>
          <body>
            <div class="center"><b>CHECKER DAPUR / BAR</b><br/>Meja: ${escapeHtml(bill.table_number)}</div>
            <div>Waktu: ${new Date().toLocaleTimeString("id-ID")}</div>
            <div>Tamu: ${escapeHtml(bill.customer_name || "-")}</div>
            <hr/>
            ${(bill.items_json || [])
              .map(
                (it) => `<div class="item">[ ] ${it.qty}x ${escapeHtml(it.name)}${it.note || it.selectedModifiersText ? `<br/><small>   * ${escapeHtml(it.selectedModifiersText || it.note)}</small>` : ""}</div>`
              )
              .join("")}
            <hr/>
            <div class="center">-- Mohon dicek sebelum disajikan --</div>
            <script>setTimeout(()=>window.print(), 300);<\/script>
          </body>
        </html>
      `);
      win.document.close();
    },

    // ---- Reservasi / Booking Meja ----
    openReservationModal: function (tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">📅 Reservasi / Booking — Meja ${escapeHtml(tbl.table_number)}</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nama Pemesan</label>
              <input id="resv-guest-name" type="text" placeholder="Contoh: Ibu Sarah" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">No. WhatsApp</label>
                <input id="resv-phone" type="tel" placeholder="0812xxxxxxxx" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              </div>
              <div>
                <label class="block font-bold mb-1">Jumlah Tamu (Pax)</label>
                <input id="resv-pax" type="number" min="1" value="${Number(tbl.capacity || 4)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              </div>
            </div>
            <div>
              <label class="block font-bold mb-1">Tanggal &amp; Jam Kedatangan</label>
              <input id="resv-time" type="text" placeholder="Contoh: Hari ini 19:00 WIB" value="Hari ini 19:00" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Catatan (Opsional)</label>
              <input id="resv-note" type="text" placeholder="Ulang tahun, kursi bayi..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveReservation('${escapeHtml(tbl.id)}')" class="px-4 py-2 rounded-xl bg-indigo-600 text-white font-extrabold cursor-pointer">Simpan Reservasi</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveReservation: async function (tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      const guestName = (document.getElementById("resv-guest-name")?.value || "").trim();
      if (!guestName) return;
      const resv = {
        guestName,
        phone: (document.getElementById("resv-phone")?.value || "").trim(),
        pax: Math.max(1, Number(document.getElementById("resv-pax")?.value || 2)),
        time: (document.getElementById("resv-time")?.value || "").trim(),
        note: (document.getElementById("resv-note")?.value || "").trim(),
        createdAt: new Date().toISOString()
      };
      tbl.status = "BOOKED";
      tbl.reservation_json = resv;
      tbl.updated_at = new Date().toISOString();

      const st = getCoreAppState();
      if (st) {
        if (!Array.isArray(st.reservations)) st.reservations = [];
        st.reservations.unshift({ id: "RESV-" + Date.now(), tableNumber: tbl.table_number, ...resv });
        persistCoreStateToCloud();
      }
      saveFnbLocalCache();
      await syncTablesToCloud([tbl]);
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast(`Meja ${tbl.table_number} dibooking untuk ${guestName}!`, "success");
      renderFnbTablesView();
    },

    checkInReservation: function (tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      const guestName = tbl.reservation_json?.guestName || "Tamu Reservasi";
      tbl.status = "KOSONG";
      tbl.reservation_json = null;
      saveFnbLocalCache();
      syncTablesToCloud([tbl]);
      fnbState.activeBillIdForPos = null;
      fnbState.isAddonViewActive = false;
      if (typeof switchModule === "function") switchModule("pos");
      if (typeof showToast === "function") showToast(`Check-In ${guestName} (Meja ${tbl.table_number}). Silakan input pesanan.`, "success");
    },

    cancelReservation: async function (tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      tbl.status = "KOSONG";
      tbl.reservation_json = null;
      tbl.updated_at = new Date().toISOString();
      saveFnbLocalCache();
      await syncTablesToCloud([tbl]);
      if (typeof showToast === "function") showToast(`Reservasi Meja ${tbl.table_number} dibatalkan.`, "info");
      renderFnbTablesView();
    },

    // ---- Bahan Baku (BOM) CRUD ----
    openAddRawMaterialModal: function () {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">🥛 Tambah Bahan Baku (Resep BOM)</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nama Bahan</label>
              <input id="mat-name" type="text" placeholder="Contoh: Biji Kopi Arabika / Susu UHT" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Satuan</label>
                <input id="mat-unit" type="text" value="gram" placeholder="gram / ml / pcs" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              </div>
              <div>
                <label class="block font-bold mb-1">Stok Awal</label>
                <input id="mat-stock" type="number" step="0.1" value="1000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Batas Stok Minimum</label>
                <input id="mat-min" type="number" step="0.1" value="200" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block font-bold mb-1">HPP per Unit (Rp)</label>
                <input id="mat-cost" type="number" min="0" value="0" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveNewRawMaterial()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Bahan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewRawMaterial: async function () {
      const name = (document.getElementById("mat-name")?.value || "").trim();
      if (!name) return;
      const st = getCoreAppState();
      ensureCrmLoyaltyStore();
      const mat = {
        id: "MAT-" + Date.now(),
        name,
        unit: (document.getElementById("mat-unit")?.value || "gram").trim(),
        stock: Math.max(0, Number(document.getElementById("mat-stock")?.value || 0)),
        minStock: Math.max(0, Number(document.getElementById("mat-min")?.value || 0)),
        costPerUnit: Math.max(0, Number(document.getElementById("mat-cost")?.value || 0))
      };
      st.rawMaterials.push(mat);
      persistCoreStateToCloud();
      await syncRawMaterialsToCloud([mat]);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderQuickStockOpnameView();
    },

    openEditRawMaterialModal: function (matId) {
      const st = getCoreAppState();
      const m = (st?.rawMaterials || []).find((x) => String(x.id) === String(matId));
      if (!m || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">✏️ Edit Bahan Baku</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nama Bahan</label>
              <input id="mat-edit-name" type="text" value="${escapeHtml(m.name)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Satuan</label>
                <input id="mat-edit-unit" type="text" value="${escapeHtml(m.unit || "gram")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              </div>
              <div>
                <label class="block font-bold mb-1">Stok Saat Ini</label>
                <input id="mat-edit-stock" type="number" step="0.1" value="${Number(m.stock || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block font-bold mb-1">Batas Stok Minimum</label>
                <input id="mat-edit-min" type="number" step="0.1" value="${Number(m.minStock || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block font-bold mb-1">HPP per Unit (Rp)</label>
                <input id="mat-edit-cost" type="number" min="0" value="${Number(m.costPerUnit || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveEditedRawMaterial('${escapeHtml(m.id)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Perubahan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveEditedRawMaterial: async function (matId) {
      const st = getCoreAppState();
      const m = (st?.rawMaterials || []).find((x) => String(x.id) === String(matId));
      if (!m) return;
      m.name = (document.getElementById("mat-edit-name")?.value || m.name).trim();
      m.unit = (document.getElementById("mat-edit-unit")?.value || m.unit).trim();
      m.stock = Math.max(0, Number(document.getElementById("mat-edit-stock")?.value || 0));
      m.minStock = Math.max(0, Number(document.getElementById("mat-edit-min")?.value || 0));
      m.costPerUnit = Math.max(0, Number(document.getElementById("mat-edit-cost")?.value || 0));
      persistCoreStateToCloud();
      await syncRawMaterialsToCloud([m]);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderQuickStockOpnameView();
    },

    confirmDeleteRawMaterial: function (matId) {
      const st = getCoreAppState();
      const m = (st?.rawMaterials || []).find((x) => String(x.id) === String(matId));
      if (!m || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black text-rose-500">🗑️ Hapus Bahan Baku?</h3>
          <p>Bahan <b>${escapeHtml(m.name)}</b> akan dihapus dari daftar bahan baku.</p>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.deleteRawMaterial('${escapeHtml(m.id)}')" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">Ya, Hapus</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    deleteRawMaterial: function (matId) {
      const st = getCoreAppState();
      if (!st) return;
      st.rawMaterials = (st.rawMaterials || []).filter((x) => String(x.id) !== String(matId));
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderQuickStockOpnameView();
    },

    showLowStockAlertsModal: function () {
      const lows = getLowStockMaterials();
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <h3 class="text-base font-black text-rose-500">⚠️ Daftar Bahan Baku Menipis</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>
          ${
            lows.length === 0
              ? `<div class="p-6 text-center text-emerald-500 font-bold">Semua stok bahan baku aman!</div>`
              : `<div class="space-y-2 max-h-60 overflow-y-auto">
                  ${lows
                    .map(
                      (m) => `<div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between">
                        <div>
                          <div class="font-extrabold">${escapeHtml(m.name)}</div>
                          <div class="text-[10px] text-slate-400">Batas Minimum: ${m.minStock} ${escapeHtml(m.unit || "")}</div>
                        </div>
                        <div class="font-mono font-black text-rose-500">Sisa: ${m.stock} ${escapeHtml(m.unit || "")}</div>
                      </div>`
                    )
                    .join("")}
                </div>`
          }
          <div class="flex justify-end">
            <button type="button" onclick="closeModal(); switchToCustomFnbTab('fnb_stock_opname');" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Kelola Stok</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    // ---- Shift Kasir Actions ----
    openCashShiftModal: function () {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">🟢 Buka Shift Kasir Baru</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nama Kasir Bertugas</label>
              <input id="shift-open-cashier" type="text" placeholder="Contoh: Rina / Kasir Pagi" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="block font-bold mb-1">Modal Awal Laci Tunai (Rp)</label>
              <input id="shift-open-cash" type="number" min="0" value="300000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveOpenCashShift()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">Mulai Shift</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveOpenCashShift: async function () {
      const st = getCoreAppState();
      ensureCrmLoyaltyStore();
      if (getActiveCashShift()) {
        if (typeof showToast === "function") showToast("Masih ada shift yang terbuka!", "warning");
        return;
      }
      const shift = {
        id: "SHF-" + Date.now(),
        cashierName: (document.getElementById("shift-open-cashier")?.value || "Kasir").trim(),
        status: "OPEN",
        openingCash: Math.max(0, Number(document.getElementById("shift-open-cash")?.value || 0)),
        expectedCash: 0,
        actualCash: null,
        variance: 0,
        movements: [],
        notes: "",
        openedAt: new Date().toISOString(),
        closedAt: null
      };
      shift.expectedCash = shift.openingCash;
      st.cashShifts.unshift(shift);
      persistCoreStateToCloud();
      await syncCashShiftToCloud(shift);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast(`Shift ${shift.cashierName} berhasil dibuka!`, "success");
      renderCashShiftView();
    },

    openCashMovementModal: function (type) {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">${type === "KAS_MASUK" ? "➕ Catat Kas Masuk Laci" : "➖ Catat Kas Keluar Operasional"}</h3>
          <div class="space-y-3">
            <div>
              <label class="block font-bold mb-1">Nominal (Rp)</label>
              <input id="mv-amount" type="number" min="1" value="50000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="block font-bold mb-1">Keterangan</label>
              <input id="mv-note" type="text" placeholder="${type === "KAS_MASUK" ? "Tambahan uang kembalian..." : "Beli es batu, galon, plastik..."}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveCashMovement('${type}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveCashMovement: async function (type) {
      const shift = getActiveCashShift();
      const st = getCoreAppState();
      if (!shift || !st) return;
      const amount = Math.max(0, Number(document.getElementById("mv-amount")?.value || 0));
      const note = (document.getElementById("mv-note")?.value || "").trim();
      if (amount <= 0) return;

      if (!Array.isArray(shift.movements)) shift.movements = [];
      shift.movements.unshift({
        id: "MV-" + Date.now(),
        type,
        amount,
        note: note || (type === "KAS_MASUK" ? "Kas Masuk" : "Kas Keluar Operasional"),
        date: new Date().toISOString()
      });
      if (type === "KAS_KELUAR" && Array.isArray(st.journals)) {
        st.journals.unshift({
          id: "JRN-CSH-" + Date.now(),
          ref: "JRN-CSH-" + Date.now(),
          date: new Date().toISOString(),
          description: `Kas Keluar Shift (${shift.cashierName}): ${note || "Operasional"}`,
          entries: [
            { accountCode: "5209", accountName: "Beban Operasional Kas Kecil / Shift", debit: amount, credit: 0 },
            { accountCode: "1101", accountName: "Kas Kasir / Laci Tunai", debit: 0, credit: amount }
          ]
        });
      }
      persistCoreStateToCloud();
      await syncCashShiftToCloud(shift);
      if (typeof closeModal === "function") closeModal();
      renderCashShiftView();
    },

    openCloseCashShiftModal: function () {
      const shift = getActiveCashShift();
      if (!shift || typeof openModal !== "function") return;
      const stats = computeShiftStats(shift);
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black text-rose-500">🔴 Tutup Shift Kasir — ${escapeHtml(shift.cashierName)}</h3>
          <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800 space-y-1">
            <div class="flex justify-between"><span>Modal Awal</span><span class="font-mono">${formatRupiah(shift.openingCash)}</span></div>
            <div class="flex justify-between"><span>Penjualan Tunai</span><span class="font-mono text-emerald-500">+${formatRupiah(stats.cashSales)}</span></div>
            <div class="flex justify-between"><span>Kas Masuk / Keluar</span><span class="font-mono">+${formatRupiah(stats.cashIn)} / -${formatRupiah(stats.cashOut)}</span></div>
            <div class="flex justify-between font-black text-sm border-t border-slate-300 dark:border-slate-700 pt-1"><span>Saldo Laci Seharusnya</span><span class="font-mono">${formatRupiah(stats.expectedCash)}</span></div>
          </div>
          <div>
            <label class="block font-bold mb-1">Jumlah Uang Tunai Fisik di Laci (Rp)</label>
            <input id="shift-actual-cash" type="number" min="0" value="${stats.expectedCash}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm font-bold" />
          </div>
          <div>
            <label class="block font-bold mb-1">Catatan Tutup Shift (Opsional)</label>
            <input id="shift-close-note" type="text" placeholder="Setoran diserahkan ke owner..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.confirmCloseCashShift()" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">Tutup Shift &amp; Cetak Z-Report</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    confirmCloseCashShift: async function () {
      const shift = getActiveCashShift();
      const st = getCoreAppState();
      if (!shift || !st) return;
      const stats = computeShiftStats(shift);
      const actualCash = Math.max(0, Number(document.getElementById("shift-actual-cash")?.value || 0));
      const variance = actualCash - stats.expectedCash;

      shift.expectedCash = stats.expectedCash;
      shift.actualCash = actualCash;
      shift.variance = variance;
      shift.notes = (document.getElementById("shift-close-note")?.value || "").trim();
      shift.status = "CLOSED";
      shift.closedAt = new Date().toISOString();

      if (variance !== 0 && Array.isArray(st.journals)) {
        const amt = Math.abs(variance);
        const ref = "JRN-VAR-" + Date.now();
        st.journals.unshift({
          id: ref,
          ref,
          date: shift.closedAt,
          description: `Selisih Kas Tutup Shift (${shift.cashierName}): ${variance > 0 ? "Lebih" : "Kurang"} ${formatRupiah(amt)}`,
          entries:
            variance < 0
              ? [
                  { accountCode: "7101", accountName: "Pendapatan / Beban Selisih Kas", debit: amt, credit: 0 },
                  { accountCode: "1101", accountName: "Kas Kasir / Laci Tunai", debit: 0, credit: amt }
                ]
              : [
                  { accountCode: "1101", accountName: "Kas Kasir / Laci Tunai", debit: amt, credit: 0 },
                  { accountCode: "7101", accountName: "Pendapatan / Beban Selisih Kas", debit: 0, credit: amt }
                ]
        });
      }

      persistCoreStateToCloud();
      await syncCashShiftToCloud(shift);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderCashShiftView();
      window.fnbActions.printShiftReport(shift.id);
    },

    printShiftReport: function (shiftId) {
      const st = getCoreAppState();
      const shift = (st?.cashShifts || []).find((s) => String(s.id) === String(shiftId));
      if (!shift) return;
      const stats = computeShiftStats(shift);
      const storeName = st?.config?.storeName || "ARTUR POS";
      const win = window.open("", "_blank", "width=360,height=560");
      if (!win) return;
      win.document.write(`
        <html>
          <head>
            <title>Z-Report Shift - ${escapeHtml(shift.cashierName)}</title>
            <style>
              body { font-family: monospace; width: 280px; margin: 12px auto; font-size: 12px; color:#000; }
              .center { text-align:center; }
              .row { display:flex; justify-content:space-between; margin:3px 0; }
              hr { border:none; border-top:1px dashed #000; margin:8px 0; }
            </style>
          </head>
          <body>
            <div class="center"><b>${escapeHtml(storeName)}</b><br/>LAPORAN SHIFT (Z-REPORT)</div>
            <hr/>
            <div>Kasir: ${escapeHtml(shift.cashierName)}</div>
            <div>Mulai: ${new Date(shift.openedAt).toLocaleString("id-ID")}</div>
            ${shift.closedAt ? `<div>Tutup: ${new Date(shift.closedAt).toLocaleString("id-ID")}</div>` : `<div>Status: MASIH BUKA</div>`}
            <hr/>
            <div class="row"><span>Total Transaksi</span><span>${stats.totalTxCount} struk</span></div>
            <div class="row"><span>Modal Awal</span><span>${formatRupiah(shift.openingCash)}</span></div>
            <div class="row"><span>Penjualan Tunai</span><span>${formatRupiah(stats.cashSales)}</span></div>
            <div class="row"><span>Non-Tunai (QRIS/EDC)</span><span>${formatRupiah(stats.nonCashSales)}</span></div>
            <div class="row"><span>Kas Masuk (+)</span><span>${formatRupiah(stats.cashIn)}</span></div>
            <div class="row"><span>Kas Keluar (-)</span><span>${formatRupiah(stats.cashOut)}</span></div>
            <hr/>
            <div class="row"><b>Expected Cash</b><b>${formatRupiah(stats.expectedCash)}</b></div>
            ${shift.actualCash !== null && shift.actualCash !== undefined ? `<div class="row"><b>Kas Fisik</b><b>${formatRupiah(shift.actualCash)}</b></div><div class="row"><b>Selisih</b><b>${shift.variance > 0 ? "+" : ""}${formatRupiah(shift.variance)}</b></div>` : ""}
            ${shift.notes ? `<hr/><div>Catatan: ${escapeHtml(shift.notes)}</div>` : ""}
            <script>setTimeout(()=>window.print(), 300);<\/script>
          </body>
        </html>
      `);
      win.document.close();
    },

    setAnalyticsPeriod: function (period) {
      fnbState.activeAnalyticsPeriod = period || "MONTH";
      renderAnalyticsAndWasteView();
    },

    // ---- Actions untuk QR Self-Order Tamu ----
    renderQrMenuList: function () {
      const qs = window._qrState;
      if (!qs) return;
      const search = (document.getElementById("qr-search")?.value || "").toLowerCase();
      const cats = ["ALL", ...Array.from(new Set(qs.catalog.map((p) => p.category || "Umum")))];

      const catTabs = document.getElementById("qr-cat-tabs");
      if (catTabs) {
        catTabs.innerHTML = cats
          .map(
            (c) => `
          <button type="button" onclick="window._qrState.activeCat='${escapeHtml(c)}'; window.fnbActions.renderQrMenuList()" class="px-3.5 py-1.5 rounded-full text-xs font-extrabold whitespace-nowrap cursor-pointer ${
              qs.activeCat === c ? "bg-cyan-500 text-slate-950" : "bg-slate-800 text-slate-300"
            }">${c === "ALL" ? "Semua Menu" : escapeHtml(c)}</button>
        `
          )
          .join("");
      }

      const filtered = qs.catalog.filter((p) => {
        const matchCat = qs.activeCat === "ALL" || (p.category || "Umum") === qs.activeCat;
        const matchSearch = !search || String(p.name || "").toLowerCase().includes(search);
        return matchCat && matchSearch;
      });

      const listEl = document.getElementById("qr-menu-list");
      if (listEl) {
        listEl.innerHTML =
          filtered.length === 0
            ? `<div class="p-8 text-center text-slate-400 text-xs">Menu tidak ditemukan. Pastikan owner sudah klik <b>Sinkron Katalog QR</b> di Denah Meja.</div>`
            : filtered
                .map(
                  (p) => `
          <div class="p-3.5 rounded-2xl bg-slate-900 border border-slate-800 flex items-center gap-3">
            ${
              p.imageUrl
                ? `<img src="${escapeHtml(p.imageUrl)}" class="w-16 h-16 rounded-xl object-cover border border-slate-700 shrink-0" />`
                : `<div class="w-16 h-16 rounded-xl bg-slate-800 flex items-center justify-center text-2xl shrink-0">🍽️</div>`
            }
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-1.5">
                <div class="font-black text-sm truncate">${escapeHtml(p.name)}</div>
                ${p.isBestSeller ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[9px] font-black">BEST</span>` : ""}
              </div>
              ${p.description ? `<div class="text-[11px] text-slate-400 truncate">${escapeHtml(p.description)}</div>` : ""}
              <div class="text-sm font-black text-cyan-400 mt-1">${formatRupiah(p.price)}</div>
            </div>
            <button type="button" onclick="window.fnbActions.qrAddItemClick('${escapeHtml(p.id)}')" class="px-3.5 py-2 rounded-xl bg-cyan-500 text-slate-950 font-black text-xs shrink-0 cursor-pointer">+ Add</button>
          </div>
        `
                )
                .join("");
      }
      window.fnbActions.updateQrCartBar();
    },

    qrAddItemClick: function (productId) {
      const qs = window._qrState;
      if (!qs) return;
      const p = qs.catalog.find((x) => String(x.id) === String(productId));
      if (!p) return;

      const mods = Array.isArray(p.modifiers) ? p.modifiers : [];
      if (mods.length > 0) {
        let ov = document.getElementById("qr-mod-overlay");
        if (!ov) {
          ov = document.createElement("div");
          ov.id = "qr-mod-overlay";
          ov.className = "fixed inset-0 z-50 bg-black/75 flex items-end justify-center p-4";
          document.body.appendChild(ov);
        }
        ov.innerHTML = `
          <div class="bg-slate-900 border border-slate-700 rounded-3xl p-5 w-full max-w-md space-y-4 text-white text-xs">
            <div class="flex items-center justify-between">
              <h3 class="font-black text-sm">Pilih Varian: ${escapeHtml(p.name)}</h3>
              <button type="button" onclick="document.getElementById('qr-mod-overlay')?.remove()" class="text-slate-400 font-bold cursor-pointer">✕</button>
            </div>
            <div class="space-y-2 max-h-52 overflow-y-auto">
              ${mods
                .map(
                  (m, idx) => `
                <label class="flex items-center justify-between p-2.5 rounded-xl bg-slate-800 cursor-pointer">
                  <span class="flex items-center gap-2">
                    <input type="checkbox" class="qr-mod-check" data-name="${escapeHtml(m.name)}" data-price="${Number(m.price || 0)}" id="qr-mod-${idx}" />
                    <span class="font-bold">${escapeHtml(m.name)}</span>
                  </span>
                  <span class="font-mono text-cyan-400">${Number(m.price || 0) > 0 ? `+${formatRupiah(m.price)}` : "Gratis"}</span>
                </label>
              `
                )
                .join("")}
            </div>
            <input id="qr-item-note" type="text" placeholder="Catatan tambahan (misal: tanpa sedotan)..." class="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-xs" />
            <button type="button" onclick="window.fnbActions.qrConfirmAddWithModifiers('${escapeHtml(p.id)}')" class="w-full py-3 rounded-xl bg-cyan-500 text-slate-950 font-black cursor-pointer">Tambahkan ke Pesanan</button>
          </div>
        `;
        return;
      }

      window.fnbActions.qrPushToCart(p, [], "");
    },

    qrConfirmAddWithModifiers: function (productId) {
      const qs = window._qrState;
      const p = qs?.catalog.find((x) => String(x.id) === String(productId));
      if (!p) return;
      const checked = Array.from(document.querySelectorAll(".qr-mod-check:checked")).map((el) => ({
        name: el.getAttribute("data-name") || "",
        price: Number(el.getAttribute("data-price") || 0)
      }));
      const note = (document.getElementById("qr-item-note")?.value || "").trim();
      document.getElementById("qr-mod-overlay")?.remove();
      window.fnbActions.qrPushToCart(p, checked, note);
    },

    qrPushToCart: function (p, modifiers, note) {
      const qs = window._qrState;
      if (!qs) return;
      const modExtra = modifiers.reduce((s, m) => s + Number(m.price || 0), 0);
      const modText = [modifiers.map((m) => m.name).join(", "), note].filter(Boolean).join(" | ");
      const sig = `${p.id}::${modText}`;
      const existing = qs.cart.find((c) => c.sig === sig);
      if (existing) existing.qty += 1;
      else {
        qs.cart.push({
          sig,
          productId: p.id,
          name: p.name,
          price: Number(p.price || 0) + modExtra,
          cost: Number(p.cost || 0),
          qty: 1,
          station: p.kdsStation || "KITCHEN",
          selectedModifiersText: modText,
          note
        });
      }
      window.fnbActions.updateQrCartBar();
    },

    qrAddToCart: function (productId) {
      window.fnbActions.qrAddItemClick(productId);
    },

    updateQrCartBar: function () {
      const qs = window._qrState;
      if (!qs) return;
      const bar = document.getElementById("qr-cart-bar");
      const count = qs.cart.reduce((s, c) => s + c.qty, 0);
      const total = qs.cart.reduce((s, c) => s + c.price * c.qty, 0);
      if (bar) {
        if (count > 0) bar.classList.remove("hidden");
        else bar.classList.add("hidden");
      }
      const cEl = document.getElementById("qr-cart-count");
      const tEl = document.getElementById("qr-cart-total");
      if (cEl) cEl.textContent = String(count);
      if (tEl) tEl.textContent = formatRupiah(total);
    },

    openQrCheckoutSheet: function (tableNumber, tenantId) {
      const qs = window._qrState;
      if (!qs || !qs.cart.length) return;
      const modal = document.createElement("div");
      modal.id = "qr-submit-overlay";
      modal.className = "fixed inset-0 z-50 bg-black/75 flex items-end justify-center p-4";
      modal.innerHTML = `
        <div class="bg-slate-900 border border-slate-700 rounded-3xl p-5 w-full max-w-md space-y-4 text-white text-xs">
          <div class="flex items-center justify-between">
            <h3 class="text-base font-black">Konfirmasi Pesanan Meja ${escapeHtml(tableNumber)}</h3>
            <button type="button" onclick="document.getElementById('qr-submit-overlay')?.remove()" class="text-slate-400 font-bold cursor-pointer">✕</button>
          </div>
          <div class="space-y-1.5 max-h-40 overflow-y-auto bg-slate-950/60 p-3 rounded-xl">
            ${qs.cart
              .map(
                (c) => `<div class="flex justify-between"><span>${c.qty}x ${escapeHtml(c.name)}${c.selectedModifiersText ? ` <small class="text-amber-400">(${escapeHtml(c.selectedModifiersText)})</small>` : ""}</span><span>${formatRupiah(c.price * c.qty)}</span></div>`
              )
              .join("")}
          </div>
          <input id="qr-guest-name" type="text" placeholder="Nama Anda (misal: Budi)" class="w-full px-3 py-2.5 rounded-xl bg-slate-800 border border-slate-700" />
          <input id="qr-guest-note" type="text" placeholder="Catatan umum untuk dapur (opsional)" class="w-full px-3 py-2.5 rounded-xl bg-slate-800 border border-slate-700" />
          <button type="button" onclick="window.fnbActions.submitQrOrder('${escapeHtml(tableNumber)}', '${escapeHtml(tenantId)}')" class="w-full py-3 rounded-xl bg-emerald-500 text-slate-950 font-black text-sm cursor-pointer">
            Kirim Pesanan Sekarang
          </button>
        </div>
      `;
      document.body.appendChild(modal);
    },

    submitQrOrder: async function (tableNumber, tenantId) {
      const qs = window._qrState;
      const sb = getSupaClient();
      if (!qs || !qs.cart.length) return;
      const cleanTenant = String(tenantId || qs.tenantId || getFnbTenantId()).trim().toUpperCase().replace(/^TENANT_/, "");
      const guestName = (document.getElementById("qr-guest-name")?.value || "Tamu QR").trim();
      const note = (document.getElementById("qr-guest-note")?.value || "").trim();
      const now = new Date().toISOString();
      const sub = qs.cart.reduce((s, x) => s + x.price * x.qty, 0);

      let targetBillId = `BILL-QR-${Date.now()}`;
      let mergedItems = qs.cart;
      let mergedSub = sub;

      if (sb) {
        try {
          const { data: existingBills } = await sb
            .from("artur_open_bills")
            .select("*")
            .eq("tenant_id", cleanTenant)
            .eq("table_number", tableNumber)
            .eq("status", "OPEN")
            .limit(1);

          if (Array.isArray(existingBills) && existingBills.length > 0) {
            const ex = existingBills[0];
            targetBillId = ex.id;
            mergedItems = [...(ex.items_json || []), ...qs.cart];
            mergedSub = mergedItems.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
          }

          await sb.from("artur_open_bills").upsert(
            {
              id: targetBillId,
              tenant_id: cleanTenant,
              table_id: `${cleanTenant}-TBL-${tableNumber}`,
              table_number: tableNumber,
              order_type: "QR_SELF_ORDER",
              customer_name: guestName,
              status: "OPEN",
              items_json: mergedItems,
              subtotal: mergedSub,
              tax_amount: 0,
              service_amount: 0,
              grand_total: mergedSub,
              notes: note,
              source: "QR_SELF_ORDER",
              bom_deducted: false,
              has_unread_qr_order: true,
              opened_at: now,
              updated_at: now
            },
            { onConflict: "id" }
          );

          await sb
            .from("artur_tables")
            .update({ status: "TERISI", active_bill_id: targetBillId, updated_at: now })
            .eq("tenant_id", cleanTenant)
            .eq("table_number", tableNumber);

          const kdsTickets = createMultiStationKdsTickets({
            tenantId: cleanTenant,
            billId: targetBillId,
            tableNumber,
            orderType: "QR_SELF_ORDER",
            items: qs.cart,
            notes: note,
            now,
            catalogProducts: qs.catalog
          });
          for (const kt of kdsTickets) {
            await sb.from("artur_kds_orders").upsert(kt, { onConflict: "id" });
          }
        } catch (e) {}
      }

      qs.cart = [];
      document.getElementById("qr-submit-overlay")?.remove();
      window.fnbActions.updateQrCartBar();
      const listEl = document.getElementById("qr-menu-list");
      if (listEl) {
        listEl.innerHTML = `<div class="p-8 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 text-center space-y-2">
          <div class="text-3xl">✅</div>
          <div class="font-black text-emerald-400">Pesanan Terkirim ke Dapur &amp; Kasir!</div>
          <p class="text-xs text-slate-300">Meja ${escapeHtml(tableNumber)} — Mohon tunggu pesanan Anda segera diantar.</p>
          <button type="button" onclick="window.fnbActions.renderQrMenuList()" class="mt-3 px-4 py-2 rounded-xl bg-cyan-500 text-slate-950 font-black text-xs cursor-pointer">Pesan Menu Lain</button>
        </div>`;
      }
    },

    qrCallWaiter: async function (tableNumber, tenantId) {
      const sb = getSupaClient();
      const cleanTenant = String(tenantId || getFnbTenantId()).trim().toUpperCase().replace(/^TENANT_/, "");
      if (sb) {
        try {
          await sb
            .from("artur_tables")
            .update({ status: "MENUNGGU_BILL", updated_at: new Date().toISOString() })
            .eq("tenant_id", cleanTenant)
            .eq("table_number", tableNumber);
        } catch (e) {}
      }
      const btn = document.querySelector("header button");
      if (btn) {
        btn.textContent = "✓ Pelayan Dipanggil";
        setTimeout(() => {
          btn.textContent = "🔔 Panggil / Bill";
        }, 4000);
      }
    }
  };

  // ==========================================================================
  // 13. HOOK CHECKOUT KASIR, DOM WATCHER (THROTTLED) & INISIALISASI UTAMA
  // ==========================================================================
  function hookCorePosFunctions() {
    hookCoreLogoutFunctions();

    if (typeof window.switchModule === "function" && !window.switchModule._fnbHooked) {
      const origSwitch = window.switchModule;
      window.switchModule = function (modName) {
        fnbState.isAddonViewActive = CUSTOM_TAB_IDS.includes(modName);
        if (CUSTOM_TAB_IDS.includes(modName)) {
          return switchToCustomFnbTab(modName);
        }
        const res = origSwitch.apply(this, arguments);
        setTimeout(() => {
          injectPosFnbActionBar();
          if (modName === "products") injectMenuSetupButtonsToProducts();
        }, 120);
        return res;
      };
      window.switchModule._fnbHooked = true;
    }

    if (typeof window.completeCheckout === "function" && !window.completeCheckout._fnbHooked) {
      const origCheckout = window.completeCheckout;
      window.completeCheckout = async function () {
        const stBefore = getCoreAppState();
        const cartSnapshot = Array.isArray(stBefore?.cart) ? stBefore.cart.map((c) => ({ ...c })) : [];
        const prevTxCount = (stBefore?.transactions || []).length;
        const activeBillId = fnbState.activeBillIdForPos;
        const hasSplitCtx = Boolean(fnbState.splitPartialContext);
        const res = await origCheckout.apply(this, arguments);

        setTimeout(() => {
          const stAfter = getCoreAppState();
          const newTxCount = (stAfter?.transactions || []).length;
          if (newTxCount > prevTxCount) {
            const latestTx = stAfter.transactions[0];
            if (latestTx) {
              postFnbAccountingJournal(latestTx);
              const { memberObj, earnedPts, usedPts } = processMemberLoyaltyOnCheckout(latestTx);
              showWhatsAppReceiptQuickModal(latestTx, memberObj, earnedPts, usedPts);
            }
            const itemsToDeduct = cartSnapshot.length ? cartSnapshot : (latestTx?.items || []);
            const bomRes = deductBomIngredientsForItems(itemsToDeduct, "Kasir POS");
            if (bomRes.deductedCount > 0) {
              syncProductsCatalogToCloud();
            }
          }
          if (hasSplitCtx) {
            finalizePartialSplitBillPayment();
          } else if (activeBillId) {
            finalizePaidOpenBill(activeBillId);
          }
          updateSidebarBadges();
        }, 280);
        return res;
      };
      window.completeCheckout._fnbHooked = true;
    }
  }

  function startPersistentDomWatcher() {
    if (!document.body || typeof MutationObserver === "undefined") return;
    if (fnbState.domObserver) {
      try {
        fnbState.domObserver.disconnect();
      } catch (e) {}
    }

    const observer = new MutationObserver(() => {
      if (fnbState.domWatchTimer) return;
      fnbState.domWatchTimer = setTimeout(() => {
        fnbState.domWatchTimer = null;
        try {
          const nav = document.getElementById("sidebar-nav");
          if (nav && !document.getElementById("nav-btn-fnb_tables")) {
            injectSidebarNavigation();
          }
          if (!document.getElementById("artur-hybrid-mode-switcher")) {
            injectHybridModeHeaderControl();
          }
          if (!document.getElementById("artur-header-utility-bar")) {
            injectHeaderUtilityControls();
          }
          const tab = getActiveTabName();
          if (tab === "pos" && !document.getElementById("fnb-pos-cart-bar")) {
            injectPosFnbActionBar();
          } else if (tab === "products") {
            injectMenuSetupButtonsToProducts();
          }
        } catch (e) {}
      }, 250);
    });

    observer.observe(document.body, { childList: true, subtree: true });
    fnbState.domObserver = observer;
  }

  function startFnbBackgroundPolling() {
    if (fnbState.pollingInterval) clearInterval(fnbState.pollingInterval);
    fnbState.pollingInterval = setInterval(() => {
      safeRun(() => {
        fnbState.pollTickCount += 1;
        hookCorePosFunctions();
        ensureNoBlankScreenFallback(false);
        captureActiveUserSessionSafely(false);
        checkFnbTenantChangeAndResync();
        pullFnbFromCloud();
        updateSidebarBadges();
        if (fnbState.pollTickCount % 15 === 0) {
          syncProductsCatalogToCloud();
        }
      });
    }, 4000);
  }

  function initArturFnbModule() {
    if (fnbState.initialized) return;
    fnbState.initialized = true;
    fnbState.bootStartedAt = Date.now();

    // Jika dibuka dari scan QR meja oleh pelanggan (?qr_table=XX)
    const params = new URLSearchParams(window.location.search);
    const qrTable = params.get("qr_table");
    if (qrTable) {
      if (fnbState.domObserver) {
        safeRun(() => fnbState.domObserver.disconnect());
        fnbState.domObserver = null;
      }
      launchCustomerQrOrderScreen(qrTable);
      return;
    }

    safeRun(ensureDynamicWebManifest);
    safeRun(setupPwaInstallListener);
    safeRun(restoreSessionOnRefreshIfValid);
    safeRun(initAutoLogoutWatcher);

    fnbState.activeTenantId = getFnbTenantId();
    safeRun(loadFnbLocalCache);
    safeRun(ensureFnbAccountingCoa);
    safeRun(ensureCrmLoyaltyStore);
    safeRun(syncHybridModeWithLicense);
    safeRun(() => verifyPosAccessFromCloud(fnbState.activeTenantId));
    safeRun(setupAudioAutoUnlock);
    safeRun(injectSidebarNavigation);
    safeRun(injectHybridModeHeaderControl);
    safeRun(injectHeaderUtilityControls);
    safeRun(hookCorePosFunctions);
    safeRun(startPersistentDomWatcher);
    safeRun(setupFnbSupabaseRealtime);

    // Tangani resume dari bfcache Chrome HP / Safari iOS (mis. setelah buka link WhatsApp)
    window.addEventListener("pageshow", () => {
      safeRun(() => {
        ensureNoBlankScreenFallback(false);
        injectHeaderUtilityControls();
        injectHybridModeHeaderControl();
        updateSidebarBadges();
      });
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        safeRun(() => ensureNoBlankScreenFallback(false));
      }
    });

    // Penjadwalan jaring pengaman bertahap agar layar putih selalu terdeteksi bahkan tanpa restore sesi
    setTimeout(() => safeRun(() => ensureNoBlankScreenFallback(false)), 1200);
    setTimeout(() => safeRun(() => ensureNoBlankScreenFallback(true)), 3200);
    setTimeout(() => safeRun(() => ensureNoBlankScreenFallback(true)), 6000);

    pullFnbFromCloud().then(() => {
      seedDefaultTablesIfEmpty();
      updateSidebarBadges();
      syncProductsCatalogToCloud();
      setTimeout(() => checkLicenseExpiryPopup(false), 1800);
      const lows = getLowStockMaterials();
      if (lows.length > 0) {
        setTimeout(() => showLowStockFloatingBanner(lows), 2600);
      }
    });

    safeRun(startKdsLiveTimer);
    safeRun(startFnbBackgroundPolling);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => setTimeout(initArturFnbModule, 250));
  } else {
    setTimeout(initArturFnbModule, 250);
  }
})();
