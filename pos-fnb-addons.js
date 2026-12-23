/* ============================================================================
 * ARTUR POS — F&B, KDS, QR SELF-ORDER, CRM LOYALTY, VOUCHER, OPNAME, ABSENSI
 * File: pos-fnb-addons.js (Version 22.12.2026.3.02)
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
 * ============================================================================ */

(function () {
  "use strict";

  const ARTUR_FNB_VERSION = "23.12.2026.3.03";
  const ARTUR_FNB_BUILD_DATE = "2026-12-23";
  window.ARTUR_FNB_VERSION = ARTUR_FNB_VERSION;

  const FNB_CACHE_PREFIX = "ARTUR_FNB_CACHE_V2_";
  const AUTOLOGOUT_CFG_KEY = "ARTUR_POS_AUTOLOGOUT_CFG_V1";
  const SESSION_SNAP_KEY = "ARTUR_POS_SESSION_SNAP_V1";
  const EXPLICIT_LOGOUT_KEY = "ARTUR_POS_EXPLICIT_LOGOUT_V1";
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
    lastActivityWriteMs: 0,
    restoredSessionOnThisLoad: false,
    isRefreshing: false,
    lastRefreshedAt: null
  };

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
    return (
      st?.deviceId ||
      st?.config?.deviceId ||
      localStorage.getItem("artur_device_id") ||
      "POS-WEB-CLIENT"
    );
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
        const startUrl = window.location.origin + window.location.pathname;
        const manifestObj = {
          name: `${storeName} — ARTUR POS`,
          short_name: "ARTUR POS",
          description: "Aplikasi Kasir POS, F&B, KDS & Inventori",
          start_url: startUrl,
          scope: window.location.origin + "/",
          display: "standalone",
          orientation: "any",
          background_color: "#0f172a",
          theme_color: "#06b6d4",
          icons: [
            { src: iconUri, sizes: "192x192", type: "image/svg+xml", purpose: "any maskable" },
            { src: iconUri, sizes: "512x512", type: "image/svg+xml", purpose: "any maskable" }
          ]
        };
        const blob = new Blob([JSON.stringify(manifestObj)], { type: "application/manifest+json" });
        const link = document.createElement("link");
        link.rel = "manifest";
        link.id = "artur-dynamic-manifest";
        link.href = URL.createObjectURL(blob);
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
  // 2A-3. SETUP AUTO-LOGOUT & ANTI-LOGOUT SAAT REFRESH BROWSER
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

  function sanitizeUserForSnapshot(user) {
    if (!user || typeof user !== "object") return null;
    const copy = {};
    const skipKeys = new Set(["password", "pin", "passcode", "passwordHash", "secret"]);
    Object.keys(user).forEach((k) => {
      if (skipKeys.has(k)) return;
      const val = user[k];
      if (val === null || ["string", "number", "boolean"].includes(typeof val) || Array.isArray(val)) {
        copy[k] = val;
      }
    });
    return Object.keys(copy).length > 0 ? copy : null;
  }

  function findLoginOverlayElement() {
    return (
      document.getElementById("login-screen") ||
      document.getElementById("login-overlay") ||
      document.getElementById("auth-screen") ||
      document.getElementById("auth-overlay") ||
      document.getElementById("pin-login-screen")
    );
  }

  function isElementVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || 1) > 0;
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
    if (detectActiveLoggedInUser()) return true;
    const loginEl = findLoginOverlayElement();
    if (loginEl && isElementVisible(loginEl)) return false;
    const nav = document.getElementById("sidebar-nav");
    return Boolean(nav && isElementVisible(nav));
  }

  function readSessionSnapshot() {
    try {
      const raw = localStorage.getItem(SESSION_SNAP_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function captureActiveUserSessionSafely(touchActivity = false) {
    if (fnbState.isLoggingOutExplicitly) return;
    try {
      if (localStorage.getItem(EXPLICIT_LOGOUT_KEY) === "1") return;
    } catch (e) {}
    if (!isUserCurrentlyLoggedIn()) return;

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
    if (fnbState.isLoggingOutExplicitly) return;
    const nowMs = Date.now();
    if (!force && nowMs - fnbState.lastActivityWriteMs < 4000) return;
    fnbState.lastActivityWriteMs = nowMs;

    if (isUserCurrentlyLoggedIn()) {
      try {
        localStorage.removeItem(EXPLICIT_LOGOUT_KEY);
      } catch (e) {}
      captureActiveUserSessionSafely(true);
    } else {
      const snap = readSessionSnapshot();
      if (snap) {
        snap.lastActivityAt = nowMs;
        try {
          localStorage.setItem(SESSION_SNAP_KEY, JSON.stringify(snap));
        } catch (e) {}
      }
    }
  }

  function applyRestoredUserToHost(snap) {
    if (!snap) return;
    try {
      if (snap.sessionEntries && typeof snap.sessionEntries === "object") {
        Object.keys(snap.sessionEntries).forEach((k) => {
          if (sessionStorage.getItem(k) === null) {
            sessionStorage.setItem(k, snap.sessionEntries[k]);
          }
        });
      }
    } catch (e) {}

    if (snap.user) {
      try {
        if (!window.currentUser) window.currentUser = snap.user;
      } catch (e) {}
      try {
        if (typeof currentUser !== "undefined" && !currentUser) currentUser = snap.user;
      } catch (e) {}
      const st = getCoreAppState();
      if (st && !st.currentUser && !st.activeUser) {
        st.currentUser = snap.user;
      }
      const loginEl = findLoginOverlayElement();
      const appShell = document.getElementById("sidebar-nav") || document.getElementById("module-container");
      if (loginEl && appShell && isElementVisible(loginEl)) {
        loginEl.classList.add("hidden");
        loginEl.style.display = "none";
      }
    }
  }

  function restoreSessionOnRefreshIfValid() {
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

    // Masih dalam masa aktif -> pertahankan sesi & perbarui timestamp aktivitas saat refresh
    fnbState.restoredSessionOnThisLoad = true;
    snap.lastActivityAt = Date.now();
    try {
      localStorage.setItem(SESSION_SNAP_KEY, JSON.stringify(snap));
    } catch (e) {}

    applyRestoredUserToHost(snap);
    // Ulangi pengecekan singkat setelah inisialisasi async script host selesai
    setTimeout(() => {
      if (!fnbState.isLoggingOutExplicitly && fnbState.restoredSessionOnThisLoad) {
        applyRestoredUserToHost(readSessionSnapshot());
      }
    }, 850);
  }

  function clearPersistedSessionForLogout() {
    fnbState.isLoggingOutExplicitly = true;
    fnbState.restoredSessionOnThisLoad = false;
    if (fnbState.autoLogoutWarnInterval) {
      clearInterval(fnbState.autoLogoutWarnInterval);
      fnbState.autoLogoutWarnInterval = null;
    }
    fnbState.autoLogoutWarnActive = false;
    try {
      localStorage.removeItem(SESSION_SNAP_KEY);
      localStorage.setItem(EXPLICIT_LOGOUT_KEY, "1");
    } catch (e) {}
  }

  function performControlledLogout(reasonText) {
    clearPersistedSessionForLogout();
    if (typeof closeModal === "function") {
      try { closeModal(); } catch (e) {}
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
                    <td class="p-3"><span class="px-2 py-0.5 rounded-full text-[10px] font-black ${m.division === "FNB" ? "bg-amber-500/20 text-amber-500" : "bg-cyan-500/20 text-cyan-500"}">${m.division}</span></td>
                    <td class="p-3 text-right font-mono">${m.qty}</td>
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
          <div class="p-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <span class="font-black text-rose-500">🗑️ Laporan Food Waste &amp; Void Dapur</span>
            <button type="button" onclick="window.fnbActions.exportWasteReportCsv()" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">
              📥 Export CSV
            </button>
          </div>
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
              <tr>
                <th class="p-3">Tanggal</th>
                <th class="p-3">Item</th>
                <th class="p-3">Meja</th>
                <th class="p-3">Alasan</th>
                <th class="p-3 text-right">Qty</th>
                <th class="p-3 text-right">Total Kerugian (HPP)</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                wasteLogs.length === 0
                  ? `<tr><td colspan="6" class="p-6 text-center text-slate-400">Tidak ada catatan Food Waste / Void pada periode ini.</td></tr>`
                  : wasteLogs
                      .map(
                        (w) => `
                  <tr>
                    <td class="p-3 font-mono text-[11px]">${new Date(w.date).toLocaleString("id-ID")}</td>
                    <td class="p-3 font-extrabold">${escapeHtml(w.itemName)}</td>
                    <td class="p-3">${escapeHtml(w.tableNumber || "-")}</td>
                    <td class="p-3 text-slate-400">${escapeHtml(w.reason || "-")}</td>
                    <td class="p-3 text-right font-mono">${w.qty}</td>
                    <td class="p-3 text-right font-mono font-black text-rose-500">${formatRupiah(w.totalCost)}</td>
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
  // 10F. HALAMAN ABSENSI SELFIE KASIR & KARYAWAN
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
            <h2 class="text-xl font-black tracking-tight">📸 Absensi Selfie Kasir &amp; Karyawan</h2>
            <p class="text-xs text-slate-400">Catat jam masuk (Clock-In) dan pulang (Clock-Out) beserta bukti foto selfie langsung dari HP / tablet kasir.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" onclick="window.fnbActions.openAttendanceSelfieModal('CLOCK_IN')" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold cursor-pointer">
              🟢 Clock-In (Masuk)
            </button>
            <button type="button" onclick="window.fnbActions.openAttendanceSelfieModal('CLOCK_OUT')" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold cursor-pointer">
              🔴 Clock-Out (Pulang)
            </button>
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
              <tr>
                <th class="p-3">Foto</th>
                <th class="p-3">Nama Karyawan</th>
                <th class="p-3">Jenis</th>
                <th class="p-3">Waktu</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                logs.length === 0
                  ? `<tr><td colspan="4" class="p-8 text-center text-slate-400">Belum ada riwayat absensi karyawan.</td></tr>`
                  : logs
                      .map(
                        (a) => `
                  <tr>
                    <td class="p-3">
                      ${
                        a.photoData
                          ? `<img src="${escapeHtml(a.photoData)}" alt="Selfie ${escapeHtml(a.staffName)}" class="w-11 h-11 rounded-xl object-cover border border-slate-300 dark:border-slate-700" />`
                          : `<div class="w-11 h-11 rounded-xl bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-lg">👤</div>`
                      }
                    </td>
                    <td class="p-3 font-extrabold">${escapeHtml(a.staffName || "-")}</td>
                    <td class="p-3">
                      <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                        a.type === "CLOCK_IN" ? "bg-emerald-500/20 text-emerald-500" : "bg-rose-500/20 text-rose-500"
                      }">
                        ${a.type === "CLOCK_IN" ? "MASUK" : "PULANG"}
                      </span>
                    </td>
                    <td class="p-3 font-mono">${new Date(a.timestamp || Date.now()).toLocaleString("id-ID")}</td>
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
  // 11. DIGITAL SELF-ORDER QR MENU (SYNC DARI SUPABASE artur_products)
  // ==========================================================================
  async function launchCustomerQrOrderScreen() {
    const params = new URLSearchParams(window.location.search);
    const qrTable = params.get("qr_table");
    if (!qrTable) return;

    const qrTenant = (params.get("tenant") || getFnbTenantId()).trim().toUpperCase().replace(/^TENANT_/, "");
    const st = getCoreAppState();
    let products = Array.isArray(st?.products) ? [...st.products] : [];
    const storeName = st?.config?.storeName || "Artur POS Cafe & Minimarket";

    let qrCart = [];
    let searchKeyword = "";
    let activeCategory = "ALL";
    let activeModProduct = null;

    document.body.innerHTML = `
      <div class="min-h-screen bg-slate-950 text-slate-100 pb-28">
        <header class="sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-4 py-3.5">
          <div class="max-w-2xl mx-auto flex items-center justify-between gap-2">
            <div>
              <div class="text-[11px] font-bold text-cyan-400 uppercase tracking-wider">${escapeHtml(storeName)}</div>
              <h1 class="text-lg font-black">📱 Self-Order • Meja ${escapeHtml(qrTable)}</h1>
            </div>
            <button type="button" id="btn-qr-call-waiter" class="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black shadow cursor-pointer">
              🔔 Panggil / Minta Bill
            </button>
          </div>
          <div class="max-w-2xl mx-auto mt-3 space-y-2">
            <input type="text" id="qr-search-input" placeholder="Cari menu favorit Anda..." class="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-cyan-400" />
            <div id="qr-category-pills" class="flex items-center gap-1.5 overflow-x-auto pb-1"></div>
          </div>
        </header>

        <div id="qr-toast" class="hidden fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-emerald-500 text-slate-950 text-xs font-black shadow-xl max-w-[90%] text-center"></div>
        <div id="qr-catalog-status" class="max-w-2xl mx-auto px-4 pt-3 text-[11px] text-slate-400">⏳ Memuat katalog menu terbaru...</div>

        <main id="qr-menu-grid-container" class="max-w-2xl mx-auto p-4 grid grid-cols-1 sm:grid-cols-2 gap-3"></main>
        <footer class="max-w-2xl mx-auto px-4 pb-6 text-center text-[10px] font-mono text-slate-600">ARTUR POS v${ARTUR_FNB_VERSION}</footer>

        <!-- Floating Cart Bar -->
        <div id="qr-cart-bar" class="hidden fixed bottom-3 left-1/2 -translate-x-1/2 z-40 w-[94%] max-w-2xl">
          <button type="button" id="btn-qr-open-cart" class="w-full px-4 py-3.5 rounded-2xl bg-gradient-to-r from-cyan-500 to-emerald-500 text-slate-950 font-black text-sm shadow-2xl flex items-center justify-between cursor-pointer">
            <span id="qr-cart-bar-count">0 item</span>
            <span>Lihat Pesanan &amp; Kirim →</span>
            <span id="qr-cart-bar-total">Rp 0</span>
          </button>
        </div>

        <!-- Modal Modifier -->
        <div id="qr-mod-modal" class="hidden fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-3">
          <div class="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700 p-5 space-y-4 text-xs">
            <div class="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 id="qr-mod-title" class="text-base font-black">Pilih Topping / Catatan</h3>
                <div id="qr-mod-base-price" class="text-amber-400 font-bold mt-0.5">Rp 0</div>
              </div>
              <button type="button" id="btn-qr-mod-close" class="p-1.5 rounded-lg bg-slate-800 cursor-pointer">✕</button>
            </div>
            <div id="qr-mod-options" class="space-y-2 max-h-52 overflow-y-auto"></div>
            <div>
              <label class="block font-bold mb-1 text-slate-300">Catatan untuk Dapur (Opsional)</label>
              <input id="qr-mod-note" type="text" placeholder="Contoh: Es sedikit, tidak pakai sambal" class="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-white" />
            </div>
            <button type="button" id="btn-qr-mod-add" class="w-full py-3 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black cursor-pointer">
              + Tambah ke Pesanan
            </button>
          </div>
        </div>

        <!-- Modal Cart & Kirim Pesanan -->
        <div id="qr-cart-modal" class="hidden fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-3">
          <div class="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700 p-5 space-y-4 text-xs max-h-[88vh] flex flex-col">
            <div class="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 class="text-base font-black">🧾 Pesanan Meja ${escapeHtml(qrTable)}</h3>
              <button type="button" id="btn-qr-cart-close" class="p-1.5 rounded-lg bg-slate-800 cursor-pointer">✕</button>
            </div>
            <div id="qr-cart-items-list" class="space-y-2 overflow-y-auto flex-1 pr-1"></div>
            <div class="space-y-2 border-t border-slate-800 pt-3">
              <div>
                <label class="block font-bold mb-1 text-slate-300">Nama Anda (Opsional)</label>
                <input id="qr-guest-name" type="text" placeholder="Tamu Meja ${escapeHtml(qrTable)}" class="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-white" />
              </div>
              <div class="flex justify-between items-center text-sm font-black">
                <span>Total Sementara</span>
                <span id="qr-cart-modal-total" class="text-amber-400">Rp 0</span>
              </div>
              <button type="button" id="btn-qr-submit-order" class="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm cursor-pointer">
                🚀 Kirim Pesanan ke Dapur
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    const showQrToast = (msg, isError = false) => {
      const toastEl = document.getElementById("qr-toast");
      if (!toastEl) return;
      toastEl.textContent = msg;
      toastEl.className = `fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl ${
        isError ? "bg-rose-500 text-white" : "bg-emerald-500 text-slate-950"
      } text-xs font-black shadow-xl max-w-[90%] text-center`;
      setTimeout(() => toastEl.classList.add("hidden"), 3200);
    };

    const renderQrCartBar = () => {
      const bar = document.getElementById("qr-cart-bar");
      if (!bar) return;
      const totalQty = qrCart.reduce((s, c) => s + Number(c.qty || 1), 0);
      const totalPrice = qrCart.reduce((s, c) => s + Number(c.price || 0) * Number(c.qty || 1), 0);
      if (totalQty <= 0) {
        bar.classList.add("hidden");
        return;
      }
      bar.classList.remove("hidden");
      const cntEl = document.getElementById("qr-cart-bar-count");
      const totEl = document.getElementById("qr-cart-bar-total");
      if (cntEl) cntEl.textContent = `${totalQty} item`;
      if (totEl) totEl.textContent = formatRupiah(totalPrice);
    };

    const renderQrCartModal = () => {
      const listEl = document.getElementById("qr-cart-items-list");
      const totEl = document.getElementById("qr-cart-modal-total");
      if (!listEl) return;
      if (!qrCart.length) {
        listEl.innerHTML = `<div class="p-6 text-center text-slate-400">Keranjang masih kosong.</div>`;
        if (totEl) totEl.textContent = formatRupiah(0);
        return;
      }
      listEl.innerHTML = qrCart
        .map(
          (item, idx) => `
          <div class="p-3 rounded-xl bg-slate-800/80 flex items-center justify-between gap-2">
            <div class="min-w-0">
              <div class="font-extrabold truncate">${escapeHtml(item.name)}</div>
              ${item.selectedModifiersText ? `<div class="text-[10px] text-cyan-400">+ ${escapeHtml(item.selectedModifiersText)}</div>` : ""}
              ${item.note ? `<div class="text-[10px] text-amber-400 italic">${escapeHtml(item.note)}</div>` : ""}
              <div class="text-[11px] text-slate-300 font-mono mt-0.5">${formatRupiah(item.price)}</div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" data-qr-cart-dec="${idx}" class="w-7 h-7 rounded-lg bg-slate-700 font-black cursor-pointer">-</button>
              <span class="w-6 text-center font-black">${item.qty}</span>
              <button type="button" data-qr-cart-inc="${idx}" class="w-7 h-7 rounded-lg bg-cyan-500 text-slate-950 font-black cursor-pointer">+</button>
            </div>
          </div>
        `
        )
        .join("");

      const totalPrice = qrCart.reduce((s, c) => s + Number(c.price || 0) * Number(c.qty || 1), 0);
      if (totEl) totEl.textContent = formatRupiah(totalPrice);

      listEl.querySelectorAll("[data-qr-cart-dec]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.getAttribute("data-qr-cart-dec"));
          if (qrCart[i]) {
            qrCart[i].qty -= 1;
            if (qrCart[i].qty <= 0) qrCart.splice(i, 1);
            renderQrCartModal();
            renderQrCartBar();
            renderQrProductsGrid();
          }
        };
      });
      listEl.querySelectorAll("[data-qr-cart-inc]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.getAttribute("data-qr-cart-inc"));
          if (qrCart[i]) {
            qrCart[i].qty += 1;
            renderQrCartModal();
            renderQrCartBar();
            renderQrProductsGrid();
          }
        };
      });
    };

    const addItemToQrCart = (prod, selectedMods = [], note = "") => {
      const modPrice = selectedMods.reduce((s, m) => s + Number(m.price || 0), 0);
      const modsText = selectedMods.map((m) => m.name).join(", ");
      const key = `${prod.id}__${modsText}__${note}`;
      const existing = qrCart.find((c) => c._key === key);
      if (existing) {
        existing.qty += 1;
      } else {
        qrCart.push({
          _key: key,
          productId: String(prod.id),
          name: String(prod.name || "Menu"),
          price: Number(prod.price || 0) + modPrice,
          cost: Number(prod.cost || 0),
          qty: 1,
          note: note || "",
          selectedModifiers: selectedMods,
          selectedModifiersText: modsText,
          station: String(prod.kdsStation || "KITCHEN").toUpperCase(),
          itemDivision: prod.itemDivision || "FNB",
          bom: Array.isArray(prod.bom) ? prod.bom : []
        });
      }
      renderQrCartBar();
      renderQrProductsGrid();
    };

    const openQrModifierSheet = (prod) => {
      activeModProduct = prod;
      const modal = document.getElementById("qr-mod-modal");
      const titleEl = document.getElementById("qr-mod-title");
      const priceEl = document.getElementById("qr-mod-base-price");
      const optsEl = document.getElementById("qr-mod-options");
      const noteEl = document.getElementById("qr-mod-note");
      if (!modal || !optsEl) return;

      if (titleEl) titleEl.textContent = prod.name;
      if (priceEl) priceEl.textContent = formatRupiah(prod.price);
      if (noteEl) noteEl.value = "";
      optsEl.innerHTML = (prod.modifiers || [])
        .map(
          (m, idx) => `
          <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-800 border border-slate-700 cursor-pointer">
            <span class="flex items-center gap-2 font-bold">
              <input type="checkbox" class="qr-mod-chk w-4 h-4 accent-cyan-400" data-mod-idx="${idx}" />
              <span>${escapeHtml(m.name)}</span>
            </span>
            <span class="font-mono text-amber-400">${Number(m.price || 0) > 0 ? `+${formatRupiah(m.price)}` : "Gratis"}</span>
          </label>
        `
        )
        .join("");
      modal.classList.remove("hidden");
    };

    const renderQrProductsGrid = () => {
      const gridContainer = document.getElementById("qr-menu-grid-container");
      if (!gridContainer) return;

      const filtered = products.filter((p) => {
        if (activeCategory !== "ALL" && String(p.category || "Umum") !== activeCategory) return false;
        if (!searchKeyword) return true;
        return (
          String(p.name || "").toLowerCase().includes(searchKeyword) ||
          String(p.category || "").toLowerCase().includes(searchKeyword)
        );
      });

      if (!filtered.length) {
        gridContainer.innerHTML = `<div class="col-span-full p-10 text-center text-xs text-slate-400 rounded-2xl border border-dashed border-slate-800">Menu tidak ditemukan atau belum disinkronkan oleh kasir.</div>`;
        return;
      }

      gridContainer.innerHTML = filtered
        .map((p) => {
          const matchingItems = qrCart.filter((c) => String(c.productId) === String(p.id));
          const qty = matchingItems.reduce((s, x) => s + Number(x.qty || 1), 0);
          const hasModifiers = Array.isArray(p.modifiers) && p.modifiers.length > 0;
          return `
            <div class="rounded-2xl bg-slate-900 border border-slate-800 p-3.5 flex flex-col justify-between gap-3">
              <div class="flex gap-3">
                ${
                  p.imageUrl
                    ? `<img src="${escapeHtml(p.imageUrl)}" onerror="this.onerror=null;this.src='https://placehold.co/120x120/1e293b/38bdf8?text=MENU';" class="w-16 h-16 rounded-xl object-cover shrink-0 bg-slate-800" />`
                    : `<div class="w-16 h-16 rounded-xl bg-slate-800 flex items-center justify-center text-2xl shrink-0">🍽️</div>`
                }
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <div class="font-extrabold text-sm truncate">${escapeHtml(p.name)}</div>
                    ${p.isBestSeller ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[9px] font-black shrink-0">★ TOP</span>` : ""}
                  </div>
                  <div class="text-[11px] text-slate-400 line-clamp-2 mt-0.5">${escapeHtml(p.description || p.category || "Menu favorit")}</div>
                  <div class="text-sm font-black text-amber-400 mt-1">${formatRupiah(p.price)}</div>
                </div>
              </div>
              <div class="flex items-center justify-between gap-2 pt-1">
                ${
                  hasModifiers
                    ? `<span class="text-[10px] text-cyan-400 font-bold">✨ Bisa pilih topping</span>`
                    : `<span class="text-[10px] text-slate-500">${escapeHtml(p.category || "Umum")}</span>`
                }
                <button type="button" data-qr-add="${escapeHtml(String(p.id))}" class="px-3.5 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black cursor-pointer">
                  ${qty > 0 ? `+ Tambah (${qty})` : "+ Tambah"}
                </button>
              </div>
            </div>
          `;
        })
        .join("");

      gridContainer.querySelectorAll("[data-qr-add]").forEach((btn) => {
        btn.onclick = () => {
          const pid = btn.getAttribute("data-qr-add");
          const prod = products.find((x) => String(x.id) === String(pid));
          if (!prod) return;
          if (Array.isArray(prod.modifiers) && prod.modifiers.length > 0) {
            openQrModifierSheet(prod);
          } else {
            addItemToQrCart(prod, [], "");
            showQrToast(`${prod.name} ditambahkan`);
          }
        };
      });
    };

    const renderQrCategories = () => {
      const catEl = document.getElementById("qr-category-pills");
      if (!catEl) return;
      const cats = ["ALL", ...Array.from(new Set(products.map((p) => String(p.category || "Umum"))))];
      catEl.innerHTML = cats
        .map(
          (c) => `<button type="button" data-qr-cat="${escapeHtml(c)}" class="px-3 py-1 rounded-full text-[11px] font-extrabold shrink-0 cursor-pointer ${
            activeCategory === c ? "bg-cyan-500 text-slate-950" : "bg-slate-800 text-slate-300"
          }">${escapeHtml(c === "ALL" ? "Semua" : c)}</button>`
        )
        .join("");
      catEl.querySelectorAll("[data-qr-cat]").forEach((btn) => {
        btn.onclick = () => {
          activeCategory = btn.getAttribute("data-qr-cat") || "ALL";
          renderQrCategories();
          renderQrProductsGrid();
        };
      });
    };

    // Event bindings halaman QR
    document.getElementById("qr-search-input")?.addEventListener("input", (e) => {
      searchKeyword = String(e.target.value || "").trim().toLowerCase();
      renderQrProductsGrid();
    });

    document.getElementById("btn-qr-mod-close")?.addEventListener("click", () => {
      document.getElementById("qr-mod-modal")?.classList.add("hidden");
    });

    document.getElementById("btn-qr-mod-add")?.addEventListener("click", () => {
      if (!activeModProduct) return;
      const selectedMods = [];
      document.querySelectorAll(".qr-mod-chk:checked").forEach((chk) => {
        const mod = (activeModProduct.modifiers || [])[Number(chk.getAttribute("data-mod-idx"))];
        if (mod) selectedMods.push(mod);
      });
      const note = document.getElementById("qr-mod-note")?.value.trim() || "";
      addItemToQrCart(activeModProduct, selectedMods, note);
      document.getElementById("qr-mod-modal")?.classList.add("hidden");
      showQrToast(`${activeModProduct.name} ditambahkan`);
    });

    document.getElementById("btn-qr-open-cart")?.addEventListener("click", () => {
      renderQrCartModal();
      document.getElementById("qr-cart-modal")?.classList.remove("hidden");
    });

    document.getElementById("btn-qr-cart-close")?.addEventListener("click", () => {
      document.getElementById("qr-cart-modal")?.classList.add("hidden");
    });

    document.getElementById("btn-qr-call-waiter")?.addEventListener("click", async () => {
      const sb = getSupaClient();
      if (!sb) {
        showQrToast("Koneksi server tidak tersedia.", true);
        return;
      }
      try {
        const now = new Date().toISOString();
        const { data: existingTbls } = await sb
          .from("artur_tables")
          .select("*")
          .eq("tenant_id", qrTenant)
          .eq("table_number", String(qrTable))
          .limit(1);
        const existingTbl = Array.isArray(existingTbls) && existingTbls[0] ? existingTbls[0] : null;
        await sb.from("artur_tables").upsert(
          {
            ...(existingTbl || {}),
            id: existingTbl?.id || `${qrTenant}-TBL-${String(qrTable).padStart(2, "0")}`,
            tenant_id: qrTenant,
            table_number: String(qrTable),
            status: "MENUNGGU_BILL",
            updated_at: now
          },
          { onConflict: "id" }
        );
        showQrToast("🔔 Pelayan telah dipanggil! Mohon tunggu sebentar.");
      } catch (e) {
        showQrToast("Gagal memanggil pelayan. Silakan coba lagi.", true);
      }
    });

    const submitBtn = document.getElementById("btn-qr-submit-order");
    if (submitBtn) {
      submitBtn.onclick = async () => {
        if (!qrCart.length) return;
        const sb = getSupaClient();
        if (!sb) {
          showQrToast("Koneksi Cloud tidak tersedia.", true);
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = "⏳ Mengirim ke Dapur...";
        try {
          const now = new Date().toISOString();
          const guestName =
            document.getElementById("qr-guest-name")?.value.trim() || `Tamu QR Meja ${qrTable}`;
          const { data: existingTbls } = await sb
            .from("artur_tables")
            .select("*")
            .eq("tenant_id", qrTenant)
            .eq("table_number", String(qrTable))
            .limit(1);
          const existingTbl = Array.isArray(existingTbls) && existingTbls[0] ? existingTbls[0] : null;
          const tblId = existingTbl?.id || `${qrTenant}-TBL-${String(qrTable).padStart(2, "0")}`;

          const { data: existingBills } = await sb
            .from("artur_open_bills")
            .select("*")
            .eq("tenant_id", qrTenant)
            .eq("table_number", String(qrTable))
            .eq("status", "OPEN")
            .limit(1);
          const existingBill = Array.isArray(existingBills) && existingBills[0] ? existingBills[0] : null;

          const cleanNewItems = qrCart.map(({ _key, ...rest }) => rest);
          const billId = existingBill?.id || `BILL-${Date.now()}`;
          const mergedItems = existingBill
            ? [...(existingBill.items_json || []), ...cleanNewItems]
            : cleanNewItems;
          const subtotal = mergedItems.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);

          await sb.from("artur_open_bills").upsert(
            {
              id: billId,
              tenant_id: qrTenant,
              table_id: tblId,
              table_number: String(qrTable),
              customer_name: existingBill?.customer_name || guestName,
              status: "OPEN",
              source: "QR_SELF_ORDER",
              has_unread_qr_order: true,
              bom_deducted: false,
              items_json: mergedItems,
              subtotal,
              grand_total: subtotal,
              opened_at: existingBill?.opened_at || now,
              updated_at: now
            },
            { onConflict: "id" }
          );

          await sb.from("artur_tables").upsert(
            {
              ...(existingTbl || {}),
              id: tblId,
              tenant_id: qrTenant,
              table_number: String(qrTable),
              status: "TERISI",
              active_bill_id: billId,
              updated_at: now
            },
            { onConflict: "id" }
          );

          const kdsTickets = createMultiStationKdsTickets({
            tenantId: qrTenant,
            billId,
            tableNumber: String(qrTable),
            orderType: "DINE_IN",
            items: cleanNewItems,
            notes: `QR Self-Order: ${guestName}`,
            now,
            catalogProducts: products
          });
          if (kdsTickets.length > 0) {
            await sb.from("artur_kds_orders").upsert(kdsTickets, { onConflict: "id" });
          }

          qrCart = [];
          renderQrCartBar();
          renderQrCartModal();
          renderQrProductsGrid();
          document.getElementById("qr-cart-modal")?.classList.add("hidden");
          submitBtn.textContent = "✅ Pesanan Terkirim!";
          showQrToast("🎉 Pesanan Anda berhasil dikirim ke dapur!");
          setTimeout(() => {
            submitBtn.disabled = false;
            submitBtn.textContent = "🚀 Kirim Pesanan ke Dapur";
          }, 3000);
        } catch (e) {
          submitBtn.disabled = false;
          submitBtn.textContent = "🚀 Kirim Pesanan ke Dapur";
          showQrToast("Gagal mengirim pesanan. Silakan coba lagi.", true);
        }
      };
    }

    // Tarik katalog menu terbaru dari Supabase artur_products
    const statusEl = document.getElementById("qr-catalog-status");
    try {
      const sb = getSupaClient();
      if (sb && qrTenant && qrTenant !== "DEFAULT_TENANT") {
        const { data, error } = await sb
          .from("artur_products")
          .select("*")
          .eq("tenant_id", qrTenant)
          .eq("is_active", true)
          .order("is_best_seller", { ascending: false })
          .order("name", { ascending: true });

        if (!error && Array.isArray(data) && data.length > 0) {
          products = data.map((row) => ({
            id: row.product_id || row.id,
            name: row.name,
            category: row.category || "Umum",
            price: Number(row.price || 0),
            cost: Number(row.cost || 0),
            stock: Number(row.stock || 0),
            imageUrl: row.image_url || "",
            description: row.description || "",
            itemDivision: row.item_division || "FNB",
            kdsStation: row.kds_station || "KITCHEN",
            isBestSeller: Boolean(row.is_best_seller),
            modifiers: Array.isArray(row.modifiers_json) ? row.modifiers_json : [],
            bom: Array.isArray(row.bom_json) ? row.bom_json : []
          }));
          if (statusEl) statusEl.textContent = `✅ ${products.length} menu live tersinkron dari Cloud`;
        } else if (statusEl) {
          statusEl.textContent = products.length
            ? `ℹ️ Menampilkan ${products.length} menu lokal`
            : `⚠️ Katalog Cloud kosong — minta kasir klik "Sinkron Katalog QR"`;
        }
      } else if (statusEl) {
        statusEl.textContent = "";
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = products.length ? `ℹ️ Menampilkan ${products.length} menu offline` : "";
    }

    renderQrCategories();
    renderQrProductsGrid();
  }

  // ==========================================================================
  // 12. PUBLIC ACTIONS (window.fnbActions)
  // ==========================================================================
  window.fnbActions = {
    // ==================== REFRESH TAMPILAN, PERUBAHAN & TRANSAKSI ====================
    async refreshAppAndData() {
      if (fnbState.isRefreshing) return;
      fnbState.isRefreshing = true;

      const hdrIcon = document.getElementById("artur-btn-refresh-icon");
      const sideIcon = document.getElementById("sidebar-refresh-icon");
      if (hdrIcon) hdrIcon.classList.add("animate-spin");
      if (sideIcon) sideIcon.classList.add("animate-spin");

      try {
        // 1. Jika ada fungsi pull snapshot cloud dari core app, jalankan
        const corePullFns = [
          window.pullFullCloudSnapshot,
          window.syncFromCloud,
          window.loadCloudState,
          window.refreshFromCloud
        ];
        for (const fn of corePullFns) {
          if (typeof fn === "function") {
            try {
              await Promise.resolve(fn(true));
              break;
            } catch (e) {}
          }
        }

        // 2. Cek pergantian tenant / lisensi & tarik ulang data F&B, meja, open bill, KDS
        checkFnbTenantChangeAndResync();
        await Promise.allSettled([verifyPosAccessFromCloud(), pullFnbFromCloud()]);

        // 3. Perbarui badge, header, dan render ulang tampilan modul aktif
        fnbState.lastRefreshedAt = Date.now();
        injectHybridModeHeaderControl();
        injectHeaderUtilityControls();
        updateSidebarBadges();

        if (fnbState.isAddonViewActive) {
          rerenderPosScreen();
        } else {
          if (typeof renderCurrentModule === "function") {
            renderCurrentModule();
          } else if (typeof window.renderCurrentModule === "function") {
            window.renderCurrentModule();
          }
          const tab = getActiveTabName();
          if (tab === "pos") injectPosFnbActionBar();
          else if (tab === "products") injectMenuSetupButtonsToProducts();
        }

        const timeLabel = new Date(fnbState.lastRefreshedAt).toLocaleTimeString("id-ID");
        if (typeof showToast === "function") {
          showToast(`✅ Data, transaksi & tampilan diperbarui (${timeLabel})!`, "success");
        }
      } catch (e) {
        if (typeof showToast === "function") {
          showToast("Gagal menyegarkan sebagian data. Pastikan koneksi internet aktif.", "warning");
        }
      } finally {
        fnbState.isRefreshing = false;
        setTimeout(() => {
          document.getElementById("artur-btn-refresh-icon")?.classList.remove("animate-spin");
          document.getElementById("sidebar-refresh-icon")?.classList.remove("animate-spin");
        }, 450);
      }
    },

    // ==================== UNDUH APLIKASI (APK / WEBAPK PWA) ====================
    openDownloadAppModal() {
      if (typeof openModal !== "function") return;
      const st = getCoreAppState();
      const rawApkUrl = String(st?.config?.apkDownloadUrl || "").trim();
      const hasValidApk = isSafeHttpUrl(rawApkUrl);
      const isInstalled = isStandaloneApp();
      const canPromptPwa = Boolean(fnbState.deferredInstallPrompt);
      const ua = navigator.userAgent || "";
      const isIos = /iPhone|iPad|iPod/i.test(ua);
      const appUrl = window.location.origin + window.location.pathname;

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div class="flex items-center gap-2.5">
              <span class="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-cyan-500 text-slate-950 flex items-center justify-center text-xl shadow">📲</span>
              <div>
                <h3 class="text-base font-black">Unduh Aplikasi (APK / Install Langsung)</h3>
                <p class="text-[11px] text-slate-400">Pasang ARTUR POS di HP Android, Tablet, iPhone, atau PC</p>
              </div>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>

          ${
            isInstalled
              ? `<div class="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-600 dark:text-emerald-300 font-extrabold text-center">
                   ✅ Aplikasi ARTUR POS sudah terpasang &amp; berjalan dalam mode Aplikasi!
                 </div>`
              : ""
          }

          <!-- OPSI 1: UNDUH FILE .APK ANDROID -->
          <div class="p-4 rounded-2xl border border-emerald-500/40 bg-emerald-500/5 space-y-2.5">
            <div class="font-black text-sm text-emerald-600 dark:text-emerald-400">1. Unduh File Installer Android (.APK)</div>
            ${
              hasValidApk
                ? `<p class="text-[11px] text-slate-500 dark:text-slate-300">Klik tombol di bawah untuk mengunduh file <b>.APK</b> langsung ke perangkat Android Anda.</p>
                   <div class="flex flex-wrap gap-2">
                     <a href="${escapeHtml(rawApkUrl)}" target="_blank" rel="noopener" download class="flex-1 text-center px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black shadow">
                       ⬇️ Unduh Sekarang (.APK)
                     </a>
                     <button type="button" onclick="window.fnbActions.copyCurrentAppUrl('${escapeHtml(rawApkUrl)}')" class="px-3 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold cursor-pointer">
                       📋 Salin Link
                     </button>
                   </div>`
                : `<p class="text-[11px] text-slate-500 dark:text-slate-300">Link file <b>.APK</b> belum diatur. Anda bisa langsung pasang via <b>Install WebAPK</b> di bawah, atau masukkan link unduhan file .APK milik Anda:</p>`
            }
            <details class="pt-1">
              <summary class="text-[11px] font-extrabold text-cyan-600 dark:text-cyan-400 cursor-pointer">⚙️ Atur / Ganti Link Download File .APK</summary>
              <div class="mt-2 space-y-2">
                <input id="inp-apk-download-url" type="url" value="${escapeHtml(rawApkUrl)}" placeholder="https://domain-anda.com/artur-pos.apk" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]" />
                <div class="flex items-center justify-between gap-2">
                  <a href="https://www.pwabuilder.com/" target="_blank" rel="noopener" class="text-[10px] font-bold text-amber-500 hover:underline">Buka PWABuilder (Ubah web → .APK) ↗</a>
                  <button type="button" onclick="window.fnbActions.saveApkDownloadUrl()" class="px-3 py-1.5 rounded-lg bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Link APK</button>
                </div>
              </div>
            </details>
          </div>

          <!-- OPSI 2: INSTALL LANGSUNG (PWA / WEBAPK) -->
          <div class="p-4 rounded-2xl border border-cyan-500/40 bg-cyan-500/5 space-y-2.5">
            <div class="font-black text-sm text-cyan-600 dark:text-cyan-400">2. Install Langsung Jadi Aplikasi (Tanpa Play Store)</div>
            ${
              canPromptPwa
                ? `<button type="button" onclick="window.fnbActions.triggerPwaInstall()" class="w-full py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-slate-950 font-black text-sm shadow cursor-pointer">
                     🚀 Unduh &amp; Install Sekarang
                   </button>`
                : isIos
                ? `<ol class="list-decimal pl-4 space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                     <li>Buka halaman ini menggunakan browser <b>Safari</b>.</li>
                     <li>Ketuk ikon <b>Share / Bagikan</b> (kotak dengan panah ke atas).</li>
                     <li>Pilih <b>Add to Home Screen / Tambahkan ke Layar Utama</b>.</li>
                   </ol>`
                : `<ol class="list-decimal pl-4 space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                     <li>Buka di <b>Google Chrome</b> / <b>Edge</b> (Android atau PC).</li>
                     <li>Ketuk menu <b>⋮</b> (pojok kanan atas browser) atau ikon Install di address bar.</li>
                     <li>Pilih <b>Install app / Tambahkan ke layar utama</b> → <b>Install</b>.</li>
                   </ol>`
            }
            <div class="flex items-center justify-between gap-2 pt-1">
              <span class="text-[10px] font-mono text-slate-400 truncate">${escapeHtml(appUrl)}</span>
              <button type="button" onclick="window.fnbActions.copyCurrentAppUrl('${escapeHtml(appUrl)}')" class="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 text-[10px] font-bold shrink-0 cursor-pointer">Salin URL</button>
            </div>
          </div>

          <div class="flex justify-end">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Tutup</button>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    async triggerPwaInstall() {
      const promptEvt = fnbState.deferredInstallPrompt;
      if (!promptEvt) {
        if (typeof showToast === "function") {
          showToast("Silakan gunakan menu browser (⋮ → Install app / Tambahkan ke layar utama).", "info");
        }
        return;
      }
      try {
        promptEvt.prompt();
        const choice = await promptEvt.userChoice;
        if (choice?.outcome === "accepted") {
          fnbState.deferredInstallPrompt = null;
          if (typeof closeModal === "function") closeModal();
        }
      } catch (e) {}
    },

    saveApkDownloadUrl() {
      const raw = document.getElementById("inp-apk-download-url")?.value.trim() || "";
      if (raw && !isSafeHttpUrl(raw)) {
        if (typeof showToast === "function") {
          showToast("Link APK harus diawali https://, http://, atau /", "warning");
        }
        return;
      }
      const st = getCoreAppState();
      if (!st) return;
      if (!st.config) st.config = {};
      st.config.apkDownloadUrl = raw;
      persistCoreStateToCloud();
      if (typeof showToast === "function") {
        showToast(raw ? "Link unduhan APK berhasil disimpan!" : "Link APK dikosongkan.", "success");
      }
      this.openDownloadAppModal();
    },

    copyCurrentAppUrl(urlToCopy) {
      const val = String(urlToCopy || window.location.origin + window.location.pathname);
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard
          .writeText(val)
          .then(() => {
            if (typeof showToast === "function") showToast("Link berhasil disalin!", "success");
          })
          .catch(() => {});
      }
    },

    // ==================== SETUP LOGOUT OTOMATIS ====================
    openAutoLogoutSetupModal() {
      if (typeof openModal !== "function") return;
      const cfg = getAutoLogoutConfig();
      const snap = readSessionSnapshot();
      const lastAct = snap?.lastActivityAt ? new Date(snap.lastActivityAt).toLocaleTimeString("id-ID") : "-";
      let remainingText = "Nonaktif (Tetap Login)";
      if (cfg.enabled && cfg.timeoutMinutes > 0 && snap?.lastActivityAt) {
        const leftMs = Math.max(0, cfg.timeoutMinutes * 60000 - (Date.now() - Number(snap.lastActivityAt)));
        const leftMin = Math.floor(leftMs / 60000);
        const leftSec = Math.floor((leftMs % 60000) / 1000);
        remainingText = `${leftMin} mnt ${leftSec} dtk lagi`;
      }
      const presets = [5, 10, 15, 30, 60, 120];

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div class="flex items-center gap-2.5">
              <span class="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-500 flex items-center justify-center text-lg">⏱️</span>
              <div>
                <h3 class="text-base font-black">Setup Logout Otomatis</h3>
                <p class="text-[11px] text-slate-400">Atur waktu idle otomatis tanpa logout saat halaman di-refresh</p>
              </div>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>

          <div class="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-700 dark:text-emerald-300 leading-relaxed">
            🛡️ <b>Anti-Logout saat Refresh Aktif:</b> Menekan <b>F5 / Refresh / Reload</b> <u>tidak akan</u> mengeluarkan akun Anda selama batas waktu idle belum tercapai.
          </div>

          <label class="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 cursor-pointer">
            <div>
              <div class="font-extrabold">Aktifkan Logout Otomatis saat Idle</div>
              <div class="text-[10px] text-slate-400">Jika mati, akun tetap login sampai tombol Logout diklik.</div>
            </div>
            <input id="inp-autologout-enabled" type="checkbox" ${cfg.enabled ? "checked" : ""} class="w-5 h-5 accent-amber-500 shrink-0" />
          </label>

          <div class="space-y-2">
            <div class="font-bold">Pilih Cepat Durasi Idle:</div>
            <div class="grid grid-cols-3 gap-2">
              ${presets
                .map(
                  (m) => `<button type="button" onclick="window.fnbActions.setAutoLogoutPreset(${m})" class="py-2 rounded-xl border font-extrabold cursor-pointer transition ${
                    Number(cfg.timeoutMinutes) === m && cfg.enabled
                      ? "border-amber-500 bg-amber-500/20 text-amber-600 dark:text-amber-300"
                      : "border-slate-300 dark:border-slate-700 hover:border-amber-500"
                  }">${m} Menit</button>`
                )
                .join("")}
            </div>
          </div>

          <div>
            <label class="font-bold block mb-1">Atau Masukkan Menit Custom (1 – 1440 menit)</label>
            <input id="inp-autologout-minutes" type="number" min="1" max="1440" value="${Number(cfg.timeoutMinutes || 30)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm font-black" />
          </div>

          <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 flex items-center justify-between text-[11px]">
            <span>Aktivitas terakhir: <b class="font-mono">${escapeHtml(lastAct)}</b></span>
            <span class="font-black text-amber-500">${escapeHtml(remainingText)}</span>
          </div>

          <div class="flex justify-end gap-2 pt-1">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveAutoLogoutSetup()" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 font-black cursor-pointer">
              💾 Simpan Pengaturan
            </button>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    setAutoLogoutPreset(minutes) {
      const chk = document.getElementById("inp-autologout-enabled");
      const inp = document.getElementById("inp-autologout-minutes");
      if (chk) chk.checked = true;
      if (inp) inp.value = String(minutes);
    },

    saveAutoLogoutSetup() {
      const enabled = Boolean(document.getElementById("inp-autologout-enabled")?.checked);
      const rawMin = Number(document.getElementById("inp-autologout-minutes")?.value || 30);
      if (enabled && (!Number.isFinite(rawMin) || rawMin < 1)) {
        if (typeof showToast === "function") showToast("Durasi minimal 1 menit!", "warning");
        return;
      }
      const saved = saveAutoLogoutConfigData({ enabled, timeoutMinutes: rawMin });
      touchSessionActivity(true);
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") {
        showToast(
          saved.enabled
            ? `Auto-logout diatur ke ${saved.timeoutMinutes} menit (aman saat refresh).`
            : "Auto-logout dinonaktifkan (akun tetap masuk sampai Logout manual).",
          "success"
        );
      }
    },

    stayLoggedInAfterWarning() {
      if (fnbState.autoLogoutWarnInterval) {
        clearInterval(fnbState.autoLogoutWarnInterval);
        fnbState.autoLogoutWarnInterval = null;
      }
      fnbState.autoLogoutWarnActive = false;
      touchSessionActivity(true);
      if (typeof closeModal === "function") closeModal();
      if (typeof showToast === "function") showToast("Sesi diperpanjang. Selamat melanjutkan aktivitas!", "success");
    },

    performLogoutNow() {
      performControlledLogout("Anda telah logout dari sistem.");
    },

    setTableAreaFilter(area) {
      fnbState.activeTableAreaFilter = area || "ALL";
      renderFnbTablesView();
    },

    acknowledgeAlertAndOpenTable(tableNumber, billId) {
      document.getElementById("fnb-floating-alert-banner")?.remove();
      const now = new Date().toISOString();
      if (tableNumber) {
        const tbl = fnbState.tables.find(
          (t) => String(t.table_number || "").trim().toUpperCase() === String(tableNumber).trim().toUpperCase()
        );
        if (tbl && tbl.status === "MENUNGGU_BILL") {
          tbl.status = tbl.active_bill_id ? "TERISI" : "KOSONG";
          tbl.updated_at = now;
          syncTablesToCloud([tbl]);
        }
      }
      if (billId) {
        const bill = fnbState.openBills.find((b) => b.id === billId);
        if (bill) {
          bill.has_unread_qr_order = false;
          bill.updated_at = now;
          syncFnbToCloud(bill, null);
        }
      }
      saveFnbLocalCache();
      switchToCustomFnbTab("fnb_tables");
    },

    openAddTableModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">+ Tambah Meja Baru</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nomor / Nama Meja</label>
              <input id="inp-new-table-num" type="text" placeholder="Contoh: 07 atau VIP-1" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">Area / Zona</label>
              <input id="inp-new-table-area" type="text" value="Indoor AC" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">Kapasitas Kursi</label>
              <input id="inp-new-table-cap" type="number" value="4" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="window.fnbActions.saveNewTable()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Meja</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewTable() {
      const num = document.getElementById("inp-new-table-num")?.value.trim();
      if (!num) return;
      const area = document.getElementById("inp-new-table-area")?.value.trim() || "Indoor AC";
      const cap = Number(document.getElementById("inp-new-table-cap")?.value || 4);
      const tenant = getFnbTenantId();
      const newTbl = {
        id: `${tenant}-TBL-${num}-${Date.now()}`,
        tenant_id: tenant,
        table_number: num,
        area_name: area,
        capacity: cap,
        status: "KOSONG",
        active_bill_id: null,
        updated_at: new Date().toISOString()
      };
      fnbState.tables.push(newTbl);
      saveFnbLocalCache();
      syncTablesToCloud([newTbl]);
      if (typeof closeModal === "function") closeModal();
      renderFnbTablesView();
    },

    deleteTable(tableId) {
      fnbState.tables = fnbState.tables.filter((t) => t.id !== tableId);
      saveFnbLocalCache();
      const sb = getSupaClient();
      if (sb) safePromise(sb.from("artur_tables").delete().eq("id", tableId));
      renderFnbTablesView();
    },

    forceClearTable(tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      const bill = fnbState.openBills.find(
        (b) => b.status === "OPEN" && (b.id === tbl.active_bill_id || b.table_number === tbl.table_number)
      );
      if (bill) {
        finalizePaidOpenBill(bill.id);
      } else {
        tbl.status = "KOSONG";
        tbl.active_bill_id = null;
        tbl.updated_at = new Date().toISOString();
        saveFnbLocalCache();
        syncTablesToCloud([tbl]);
        updateSidebarBadges();
        renderFnbTablesView();
      }
      if (typeof showToast === "function") {
        showToast(`Meja ${tbl.table_number} berhasil dikosongkan.`, "success");
      }
    },

    clearTableCallStatus(tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      tbl.status = tbl.active_bill_id ? "TERISI" : "KOSONG";
      tbl.updated_at = new Date().toISOString();
      saveFnbLocalCache();
      syncTablesToCloud([tbl]);
      renderFnbTablesView();
    },

    openNewBillForTable(tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      const tenant = getFnbTenantId();
      const now = new Date().toISOString();
      const billId = `BILL-${Date.now()}`;
      const newBill = {
        id: billId,
        tenant_id: tenant,
        table_id: tbl.id,
        table_number: tbl.table_number,
        customer_name: `Meja ${tbl.table_number}`,
        status: "OPEN",
        source: "POS",
        items_json: [],
        subtotal: 0,
        grand_total: 0,
        opened_at: now,
        updated_at: now
      };
      tbl.status = "TERISI";
      tbl.active_bill_id = billId;
      tbl.updated_at = now;

      fnbState.openBills.push(newBill);
      fnbState.activeBillIdForPos = billId;
      fnbState.isAddonViewActive = false;
      saveFnbLocalCache();
      syncFnbToCloud(newBill, null);
      updateSidebarBadges();

      if (typeof switchModule === "function") {
        switchModule("pos");
      }
      if (typeof showToast === "function") {
        showToast(`Meja ${tbl.table_number} aktif! Silakan pilih menu lalu klik Simpan Meja atau Bayar.`, "info");
      }
    },

    // ==================== SPLIT BILL (BAYAR SEBAGIAN) ====================
    openSplitBillModal(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill || typeof openModal !== "function") {
        if (typeof showToast === "function") showToast("Open bill meja tidak ditemukan.", "warning");
        return;
      }

      const items = bill.items_json || [];
      if (!items.length) {
        if (typeof showToast === "function") showToast("Belum ada item untuk di-split.", "warning");
        return;
      }

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-black">✂️ Split Bill — Meja ${escapeHtml(bill.table_number)}</h3>
              <p class="text-[11px] text-slate-400">Pilih item &amp; jumlah yang akan dibayar sekarang. Sisa item tetap tersimpan di meja.</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>

          <div class="space-y-2 max-h-72 overflow-y-auto pr-1">
            ${items
              .map(
                (it, idx) => `
              <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-between gap-3">
                <label class="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer">
                  <input type="checkbox" id="split-chk-${idx}" class="w-4 h-4 accent-purple-600 shrink-0" checked />
                  <div class="min-w-0">
                    <div class="font-extrabold truncate">${escapeHtml(it.name)}</div>
                    <div class="text-[11px] text-slate-400">${formatRupiah(it.price)} • Maks qty: <b>${Number(it.qty || 1)}</b></div>
                  </div>
                </label>
                <div class="flex items-center gap-1.5 shrink-0">
                  <span class="text-[10px] text-slate-400">Bayar:</span>
                  <input type="number" id="split-qty-${idx}" min="1" max="${Number(it.qty || 1)}" value="${Number(it.qty || 1)}" class="w-16 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-center font-bold" />
                </div>
              </div>
            `
              )
              .join("")}
          </div>

          <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.applySplitBillToPos('${escapeHtml(bill.id)}')" class="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-black cursor-pointer">
              💳 Lanjut Bayar Item Terpilih
            </button>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    applySplitBillToPos(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill) return;

      const items = bill.items_json || [];
      const selectedItems = [];
      const paidIndicesQty = {};

      items.forEach((it, idx) => {
        const chk = document.getElementById(`split-chk-${idx}`);
        const qtyInp = document.getElementById(`split-qty-${idx}`);
        if (!chk || !chk.checked) return;

        const maxQty = Math.max(1, Number(it.qty || 1));
        const payQty = Math.min(maxQty, Math.max(1, Number(qtyInp?.value || maxQty)));

        paidIndicesQty[idx] = payQty;
        selectedItems.push({ ...it, qty: payQty });
      });

      if (!selectedItems.length) {
        if (typeof showToast === "function") showToast("Pilih minimal 1 item untuk di-split!", "warning");
        return;
      }

      fnbState.splitPartialContext = {
        billId: bill.id,
        paidIndicesQty
      };
      fnbState.activeBillIdForPos = bill.id;

      if (typeof cart !== "undefined") {
        cart.length = 0;
        selectedItems.forEach((i) => cart.push(i));
      }
      if (Array.isArray(window.cart)) {
        window.cart.length = 0;
        selectedItems.forEach((i) => window.cart.push(i));
      }

      fnbState.isAddonViewActive = false;
      if (typeof closeModal === "function") closeModal();
      if (typeof switchModule === "function") switchModule("pos");
      rerenderPosScreen();
      if (typeof showToast === "function") {
        showToast(`Split Bill Meja ${bill.table_number} (${selectedItems.length} item) dimuat ke kasir!`, "success");
      }
    },

    // ==================== MOVE TABLE (PINDAH MEJA) ====================
    openMoveTableModal(fromTableId) {
      const fromTbl = fnbState.tables.find((t) => t.id === fromTableId);
      if (!fromTbl || typeof openModal !== "function") return;

      const emptyTables = fnbState.tables.filter((t) => t.id !== fromTableId && t.status === "KOSONG");

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-black">⇄ Pindah Meja — Dari Meja ${escapeHtml(fromTbl.table_number)}</h3>
              <p class="text-[11px] text-slate-400">Pilih meja kosong tujuan. Open Bill &amp; tiket KDS akan otomatis ikut berpindah.</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg">✕</button>
          </div>

          ${
            emptyTables.length === 0
              ? `<div class="p-6 text-center text-slate-400 font-bold">Tidak ada meja kosong yang tersedia saat ini.</div>`
              : `<div class="grid grid-cols-3 gap-2 max-h-60 overflow-y-auto">
                  ${emptyTables
                    .map(
                      (t) => `
                    <button type="button" onclick="window.fnbActions.executeMoveTable('${escapeHtml(fromTbl.id)}', '${escapeHtml(t.id)}')" class="p-3 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-sky-500 hover:bg-sky-500/10 text-center cursor-pointer transition">
                      <div class="font-black text-sm">Meja ${escapeHtml(t.table_number)}</div>
                      <div class="text-[10px] text-slate-400">${escapeHtml(t.area_name || "Indoor")}</div>
                    </button>
                  `
                    )
                    .join("")}
                </div>`
          }
        </div>
      `,
        "max-w-md"
      );
    },

    async executeMoveTable(fromTableId, toTableId) {
      const fromTbl = fnbState.tables.find((t) => t.id === fromTableId);
      const toTbl = fnbState.tables.find((t) => t.id === toTableId);
      if (!fromTbl || !toTbl) return;

      const now = new Date().toISOString();
      const bill = fnbState.openBills.find(
        (b) => b.status === "OPEN" && (b.id === fromTbl.active_bill_id || b.table_number === fromTbl.table_number)
      );

      if (bill) {
        bill.table_id = toTbl.id;
        bill.table_number = toTbl.table_number;
        bill.customer_name =
          bill.customer_name === `Meja ${fromTbl.table_number}` ? `Meja ${toTbl.table_number}` : bill.customer_name;
        bill.updated_at = now;
      }

      const updatedKds = [];
      fnbState.kdsOrders.forEach((k) => {
        if (
          k.status !== "SELESAI" &&
          ((bill && k.bill_id === bill.id) || String(k.table_number) === String(fromTbl.table_number))
        ) {
          k.table_number = toTbl.table_number;
          updatedKds.push(k);
        }
      });

      toTbl.status = fromTbl.status === "MENUNGGU_BILL" ? "MENUNGGU_BILL" : "TERISI";
      toTbl.active_bill_id = bill ? bill.id : null;
      toTbl.updated_at = now;

      fromTbl.status = "KOSONG";
      fromTbl.active_bill_id = null;
      fromTbl.updated_at = now;

      saveFnbLocalCache();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderFnbTablesView();

      try {
        const sb = getSupaClient();
        const cleanTenant = getFnbTenantId();
        if (sb) {
          await sb.from("artur_tables").upsert(
            [
              { ...fromTbl, tenant_id: cleanTenant },
              { ...toTbl, tenant_id: cleanTenant }
            ],
            { onConflict: "id" }
          );
          if (bill) {
            await sb.from("artur_open_bills").upsert({ ...bill, tenant_id: cleanTenant }, { onConflict: "id" });
          }
          if (updatedKds.length > 0) {
            await sb.from("artur_kds_orders").upsert(
              updatedKds.map((k) => ({ ...k, tenant_id: cleanTenant })),
              { onConflict: "id" }
            );
          }
        }
      } catch (e) {}

      if (typeof showToast === "function") {
        showToast(`Meja ${fromTbl.table_number} berhasil dipindah ke Meja ${toTbl.table_number}!`, "success");
      }
    },

    // ==================== JOIN TABLE (GABUNG MEJA) ====================
    openJoinTableModal(sourceTableId) {
      const srcTbl = fnbState.tables.find((t) => t.id === sourceTableId);
      if (!srcTbl || typeof openModal !== "function") return;

      const occupiedTargets = fnbState.tables.filter((t) => {
        if (t.id === sourceTableId) return false;
        return fnbState.openBills.some(
          (b) => b.status === "OPEN" && (b.id === t.active_bill_id || b.table_number === t.table_number)
        );
      });

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-black">🔗 Gabung Meja — Dari Meja ${escapeHtml(srcTbl.table_number)}</h3>
              <p class="text-[11px] text-slate-400">Semua item dari Meja ${escapeHtml(srcTbl.table_number)} akan digabung ke bill meja tujuan.</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg">✕</button>
          </div>

          ${
            occupiedTargets.length === 0
              ? `<div class="p-6 text-center text-slate-400 font-bold">Belum ada meja terisi lain untuk digabungkan.</div>`
              : `<div class="grid grid-cols-2 gap-2 max-h-60 overflow-y-auto">
                  ${occupiedTargets
                    .map((t) => {
                      const targetBill = fnbState.openBills.find(
                        (b) => b.status === "OPEN" && (b.id === t.active_bill_id || b.table_number === t.table_number)
                      );
                      return `
                      <button type="button" onclick="window.fnbActions.executeJoinTable('${escapeHtml(srcTbl.id)}', '${escapeHtml(t.id)}')" class="p-3 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-indigo-500 hover:bg-indigo-500/10 text-left cursor-pointer transition">
                        <div class="font-black text-sm">Meja ${escapeHtml(t.table_number)}</div>
                        <div class="text-[10px] text-amber-500 font-bold">${formatRupiah(targetBill?.grand_total || targetBill?.subtotal || 0)}</div>
                        <div class="text-[10px] text-slate-400">${escapeHtml(t.area_name || "Indoor")}</div>
                      </button>
                    `;
                    })
                    .join("")}
                </div>`
          }
        </div>
      `,
        "max-w-md"
      );
    },

    async executeJoinTable(sourceTableId, targetTableId) {
      const srcTbl = fnbState.tables.find((t) => t.id === sourceTableId);
      const tgtTbl = fnbState.tables.find((t) => t.id === targetTableId);
      if (!srcTbl || !tgtTbl) return;

      const srcBill = fnbState.openBills.find(
        (b) => b.status === "OPEN" && (b.id === srcTbl.active_bill_id || b.table_number === srcTbl.table_number)
      );
      const tgtBill = fnbState.openBills.find(
        (b) => b.status === "OPEN" && (b.id === tgtTbl.active_bill_id || b.table_number === tgtTbl.table_number)
      );

      if (!srcBill || !tgtBill) {
        if (typeof showToast === "function") showToast("Salah satu meja tidak memiliki Open Bill aktif.", "warning");
        return;
      }

      const now = new Date().toISOString();

      const mergedItems = [
        ...(tgtBill.items_json || []),
        ...(srcBill.items_json || []).map((it) => ({
          ...it,
          note: it.note ? `${it.note} (ex Meja ${srcTbl.table_number})` : `(ex Meja ${srcTbl.table_number})`
        }))
      ];
      tgtBill.items_json = mergedItems;
      const totals = computeBillTotals(tgtBill);
      tgtBill.subtotal = totals.grossItems;
      tgtBill.grand_total = totals.grandTotal;
      tgtBill.updated_at = now;

      srcBill.status = "MERGED";
      srcBill.has_unread_qr_order = false;
      srcBill.updated_at = now;
      fnbState.recentlyPaidBillIds.set(srcBill.id, Date.now());

      const srcNumKey = String(srcTbl.table_number || "").trim().toUpperCase();
      if (srcNumKey) fnbState.recentlyClearedTableNumbers.set(srcNumKey, Date.now());

      srcTbl.status = "KOSONG";
      srcTbl.active_bill_id = null;
      srcTbl.merged_into_table_id = tgtTbl.id;
      srcTbl.updated_at = now;

      tgtTbl.status = "TERISI";
      tgtTbl.active_bill_id = tgtBill.id;
      tgtTbl.updated_at = now;

      // Alihkan juga tiket KDS aktif dari meja asal ke meja tujuan
      const updatedKds = [];
      fnbState.kdsOrders.forEach((k) => {
        if (
          k.status !== "SELESAI" &&
          (k.bill_id === srcBill.id || String(k.table_number) === String(srcTbl.table_number))
        ) {
          k.bill_id = tgtBill.id;
          k.table_number = tgtTbl.table_number;
          updatedKds.push(k);
        }
      });

      saveFnbLocalCache();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderFnbTablesView();

      try {
        const sb = getSupaClient();
        const cleanTenant = getFnbTenantId();
        if (sb) {
          await sb.from("artur_open_bills").upsert(
            [
              { ...tgtBill, tenant_id: cleanTenant },
              { ...srcBill, tenant_id: cleanTenant }
            ],
            { onConflict: "id" }
          );
          await sb.from("artur_tables").upsert(
            [
              { ...srcTbl, tenant_id: cleanTenant },
              { ...tgtTbl, tenant_id: cleanTenant }
            ],
            { onConflict: "id" }
          );
          if (updatedKds.length > 0) {
            await sb.from("artur_kds_orders").upsert(
              updatedKds.map((k) => ({ ...k, tenant_id: cleanTenant })),
              { onConflict: "id" }
            );
          }
        }
      } catch (e) {}

      if (typeof showToast === "function") {
        showToast(`Meja ${srcTbl.table_number} berhasil digabung ke Meja ${tgtTbl.table_number}!`, "success");
      }
    },

    // ==================== VOID / HAPUS ITEM OPEN BILL (WASTE JURNAL) ====================
    openManageBillItemsModal(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill || typeof openModal !== "function") return;
      const items = bill.items_json || [];

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-black">🗑️ Kelola / Void Item — Meja ${escapeHtml(bill.table_number)}</h3>
              <p class="text-[11px] text-slate-400">Pilih "Waste" jika makanan sudah dimasak agar HPP/bahan baku otomatis dijurnal ke Beban Food Waste (5205).</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg">✕</button>
          </div>
          <div class="space-y-2 max-h-72 overflow-y-auto">
            ${
              items.length === 0
                ? `<div class="p-6 text-center text-slate-400">Belum ada item.</div>`
                : items
                    .map(
                      (it, idx) => `
                  <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="font-extrabold truncate">${escapeHtml(it.name)} <span class="text-amber-500">x${Number(it.qty || 1)}</span></div>
                      <div class="text-[11px] text-slate-400">${formatRupiah(Number(it.price || 0) * Number(it.qty || 1))}</div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <button type="button" onclick="window.fnbActions.voidBillItem('${escapeHtml(bill.id)}', ${idx}, false)" class="px-2.5 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 font-bold cursor-pointer">Batal</button>
                      <button type="button" onclick="window.fnbActions.voidBillItem('${escapeHtml(bill.id)}', ${idx}, true)" class="px-2.5 py-1.5 rounded-lg bg-rose-500/20 text-rose-500 font-bold cursor-pointer">Waste</button>
                    </div>
                  </div>
                `
                    )
                    .join("")
            }
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    voidBillItem(billId, itemIdx, isCookedWaste) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill || !Array.isArray(bill.items_json) || !bill.items_json[itemIdx]) return;

      const removed = bill.items_json.splice(itemIdx, 1)[0];
      bill.subtotal = bill.items_json.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
      bill.grand_total = computeBillTotals(bill).grandTotal;
      bill.updated_at = new Date().toISOString();

      if (isCookedWaste) {
        postVoidWasteJournal({ item: removed, tableNumber: bill.table_number, reason: "Void Dapur (Sudah Dimasak)" });
      } else if (removed.bomDeducted) {
        restoreBomIngredientsForItem(removed);
      }

      if (bill.items_json.length === 0) {
        finalizePaidOpenBill(bill.id);
      } else {
        saveFnbLocalCache();
        syncFnbToCloud(bill, null);
        updateSidebarBadges();
      }

      if (typeof closeModal === "function") closeModal();
      renderFnbTablesView();
      if (typeof showToast === "function") {
        showToast(
          isCookedWaste
            ? `"${removed.name}" di-void & dijurnal ke Beban Food Waste (5205).`
            : `"${removed.name}" dibatalkan dari Meja ${bill.table_number}.`,
          "info"
        );
      }
    },

    openSaveToTableModal() {
      const currentCart = typeof cart !== "undefined" ? cart : window.cart || [];
      if (!currentCart.length) {
        if (typeof showToast === "function") showToast("Keranjang masih kosong!", "warning");
        return;
      }

      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">🍽️ Simpan Pesanan ke Meja (Open Bill &amp; KDS)</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg">✕</button>
          </div>
          <div class="grid grid-cols-3 gap-2 max-h-60 overflow-y-auto">
            ${fnbState.tables
              .map(
                (t) => `
              <button type="button" onclick="window.fnbActions.commitCartToTable('${escapeHtml(t.id)}')" class="p-3 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-amber-500 text-center font-black cursor-pointer">
                <div>Meja ${escapeHtml(t.table_number)}</div>
                <div class="text-[10px] font-normal text-slate-400">${escapeHtml(t.status)}</div>
              </button>
            `
              )
              .join("")}
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    commitCartToTable(tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      const currentCart = typeof cart !== "undefined" ? cart : window.cart || [];
      if (!tbl || !currentCart.length) return;

      const tenant = getFnbTenantId();
      const now = new Date().toISOString();
      let bill = fnbState.openBills.find(
        (b) => b.status === "OPEN" && (b.id === tbl.active_bill_id || b.table_number === tbl.table_number)
      );

      if (!bill) {
        bill = {
          id: `BILL-${Date.now()}`,
          tenant_id: tenant,
          table_id: tbl.id,
          table_number: tbl.table_number,
          customer_name: `Meja ${tbl.table_number}`,
          status: "OPEN",
          source: "POS",
          items_json: [],
          subtotal: 0,
          grand_total: 0,
          opened_at: now,
          updated_at: now
        };
        fnbState.openBills.push(bill);
      }

      const clonedItems = JSON.parse(JSON.stringify(currentCart)).filter((it) => !it.isBillDiscountLine);
      const isEditingSameBill = fnbState.activeBillIdForPos && fnbState.activeBillIdForPos === bill.id;
      const newItemsOnly = clonedItems.filter((it) => !it.bomDeducted && Number(it.price || 0) >= 0);

      if (newItemsOnly.length > 0) {
        deductBomIngredientsForItems(newItemsOnly, `Meja ${tbl.table_number}`);
      }
      clonedItems.forEach((it) => {
        if (it.basePriceBeforeDisc !== undefined) {
          it.price = it.basePriceBeforeDisc;
          delete it.basePriceBeforeDisc;
        }
        if (Number(it.price || 0) >= 0) it.bomDeducted = true;
      });

      bill.items_json = isEditingSameBill ? clonedItems : [...(bill.items_json || []), ...clonedItems];
      bill.subtotal = bill.items_json.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
      bill.grand_total = computeBillTotals(bill).grandTotal;
      bill.updated_at = now;

      tbl.status = "TERISI";
      tbl.active_bill_id = bill.id;
      tbl.updated_at = now;

      const itemsForKds = isEditingSameBill ? newItemsOnly : clonedItems;
      const kdsTickets = itemsForKds.length
        ? createMultiStationKdsTickets({
            tenantId: tenant,
            billId: bill.id,
            tableNumber: tbl.table_number,
            orderType: "DINE_IN",
            items: itemsForKds,
            notes: `Meja ${tbl.table_number}`,
            now
          })
        : [];
      kdsTickets.forEach((tkt) => fnbState.kdsOrders.unshift(tkt));

      if (typeof cart !== "undefined") cart.length = 0;
      if (Array.isArray(window.cart)) window.cart.length = 0;
      fnbState.activeBillIdForPos = null;

      saveFnbLocalCache();
      syncFnbToCloud(bill, kdsTickets[0] || null);
      if (kdsTickets.length > 1) {
        const sb = getSupaClient();
        if (sb) safePromise(sb.from("artur_kds_orders").upsert(kdsTickets, { onConflict: "id" }));
      }

      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      rerenderPosScreen();
      if (typeof showToast === "function") {
        showToast(
          kdsTickets.length
            ? `Pesanan tersimpan di Meja ${tbl.table_number} & dikirim ke KDS!`
            : `Open Bill Meja ${tbl.table_number} berhasil diperbarui!`,
          "success"
        );
      }
    },

    loadBillToPosCheckout(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill) return;

      const totals = computeBillTotals(bill);
      const items = totals.lineDetails.map((d) => {
        const netUnitPrice = d.qty > 0 ? Math.round(d.net / d.qty) : d.unitPrice;
        return {
          ...JSON.parse(JSON.stringify(d.item)),
          price: netUnitPrice,
          basePriceBeforeDisc: d.unitPrice
        };
      });
      if (totals.billDiscountRp > 0) {
        items.push({
          id: "BILLDISC-" + bill.id,
          name: `Diskon Bill Meja ${bill.table_number}`,
          price: -totals.billDiscountRp,
          qty: 1,
          isBillDiscountLine: true
        });
      }
      if (typeof cart !== "undefined") {
        cart.length = 0;
        items.forEach((i) => cart.push(i));
      }
      if (Array.isArray(window.cart)) {
        window.cart.length = 0;
        items.forEach((i) => window.cart.push(i));
      }

      fnbState.splitPartialContext = null;
      fnbState.activeBillIdForPos = bill.id;
      fnbState.isAddonViewActive = false;
      if (typeof switchModule === "function") {
        switchModule("pos");
      }
      rerenderPosScreen();
      if (typeof showToast === "function") {
        showToast(`Open Bill Meja ${bill.table_number} dimuat ke kasir!`, "info");
      }
    },

    sendCurrentCartToKdsOnly() {
      const currentCart = typeof cart !== "undefined" ? cart : window.cart || [];
      if (!currentCart.length) {
        if (typeof showToast === "function") showToast("Keranjang masih kosong!", "warning");
        return;
      }
      const now = new Date().toISOString();
      const tenantId = getFnbTenantId();
      const tickets = createMultiStationKdsTickets({
        tenantId,
        billId: fnbState.activeBillIdForPos || `POS-${Date.now()}`,
        tableNumber: "COUNTER / TAKE-AWAY",
        orderType: "TAKE_AWAY",
        items: currentCart,
        notes: "Pesanan Langsung Kasir",
        now
      });
      if (!tickets.length) {
        if (typeof showToast === "function") {
          showToast("Tidak ada item F&B olahan di keranjang (item ritel tidak dikirim ke KDS).", "info");
        }
        return;
      }
      tickets.forEach((t) => fnbState.kdsOrders.unshift(t));
      saveFnbLocalCache();
      const sb = getSupaClient();
      if (sb) safePromise(sb.from("artur_kds_orders").upsert(tickets, { onConflict: "id" }));
      updateSidebarBadges();
      if (typeof showToast === "function") {
        showToast(`${tickets.length} tiket KDS berhasil dikirim ke Dapur/Barista!`, "success");
      }
    },

    updateKdsStatus(kdsId, nextStatus) {
      const ord = fnbState.kdsOrders.find((o) => o.id === kdsId);
      if (!ord) return;
      ord.status = nextStatus;
      if (nextStatus === "DIMASAK") ord.started_at = new Date().toISOString();
      if (nextStatus === "SELESAI") ord.completed_at = new Date().toISOString();

      saveFnbLocalCache();
      const sb = getSupaClient();
      if (sb) safePromise(sb.from("artur_kds_orders").upsert(ord, { onConflict: "id" }));
      updateSidebarBadges();
      renderFnbKdsView();
    },

    openTableQrModal(tableNumber) {
      if (typeof openModal !== "function") return;
      const tenant = getFnbTenantId();
      const baseUrl = window.location.href.split("?")[0];
      const qrTargetUrl = `${baseUrl}?qr_table=${encodeURIComponent(tableNumber)}&tenant=${encodeURIComponent(tenant)}`;
      const qrImgUrl = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=12&data=${encodeURIComponent(
        qrTargetUrl
      )}`;

      openModal(
        `
        <div class="p-6 space-y-4 text-xs text-center">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 text-left">
            <div>
              <h3 class="text-base font-black">📱 QR Self-Order — Meja ${escapeHtml(tableNumber)}</h3>
              <p class="text-[11px] text-slate-400">Scan kamera HP tamu untuk pesan langsung ke dapur</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg">✕</button>
          </div>
          <div class="p-4 rounded-2xl bg-white inline-block mx-auto shadow">
            <img id="qr-preview-image" src="${qrImgUrl}" crossorigin="anonymous" alt="QR Meja ${escapeHtml(
          tableNumber
        )}" class="w-56 h-56 mx-auto" />
          </div>
          <div class="text-[11px] font-mono break-all text-slate-400 bg-slate-100 dark:bg-slate-800 p-2.5 rounded-xl">
            ${escapeHtml(qrTargetUrl)}
          </div>
          <div class="flex flex-wrap justify-center gap-2 pt-1">
            <button type="button" onclick="window.fnbActions.printTableQrCard('${escapeHtml(
              tableNumber
            )}', '${escapeHtml(qrImgUrl)}')" class="px-4 py-2.5 rounded-xl bg-amber-500 text-navy-950 font-black cursor-pointer">
              🖨️ Cetak Kartu QR
            </button>
            <a href="${qrTargetUrl}" target="_blank" rel="noopener" class="px-4 py-2.5 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold">
              🔗 Buka Simulasi HP Tamu
            </a>
          </div>
        </div>
      `,
        "max-w-md"
      );
    },

    printTableQrCard(tableNumber, qrImgUrl) {
      const st = getCoreAppState();
      const storeName = st?.config?.storeName || "Artur POS";
      const printWin = window.open("", "_blank", "width=460,height=640");
      if (!printWin) return;

      printWin.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Cetak QR Meja ${escapeHtml(tableNumber)}</title>
          <style>
            body { font-family: system-ui, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #fff; }
            .card { border: 3px solid #0f172a; border-radius: 24px; padding: 28px; text-align: center; width: 320px; }
            .store { font-size: 13px; font-weight: 800; color: #0284c7; text-transform: uppercase; letter-spacing: 1px; }
            .table { font-size: 28px; font-weight: 900; margin: 6px 0 16px; color: #0f172a; }
            img { width: 240px; height: 240px; display: block; margin: 0 auto 16px; }
            .hint { font-size: 12px; color: #475569; font-weight: 600; }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="store">${escapeHtml(storeName)}</div>
            <div class="table">MEJA ${escapeHtml(tableNumber)}</div>
            <img id="qr-print-img" src="${qrImgUrl}" />
            <div class="hint">Scan QR Code dengan kamera HP Anda untuk melihat menu &amp; memesan langsung</div>
          </div>
          <script>
            const img = document.getElementById('qr-print-img');
            img.onload = function() { setTimeout(() => { window.print(); window.close(); }, 250); };
            img.onerror = function() { window.print(); };
          </script>
        </body>
        </html>
      `);
      printWin.document.close();
    },

    openAddMemberModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">👑 Daftar Member Loyalty Baru</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nama Lengkap</label>
              <input id="inp-crm-name" type="text" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">No. WhatsApp</label>
              <input id="inp-crm-phone" type="text" placeholder="0812..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="window.fnbActions.saveNewMember()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Member</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewMember() {
      const name = document.getElementById("inp-crm-name")?.value.trim();
      const phone = document.getElementById("inp-crm-phone")?.value.trim();
      if (!name) return;
      const st = getCoreAppState();
      if (!st) return;
      if (!Array.isArray(st.members)) st.members = [];
      st.members.unshift({
        id: "MBR-" + Date.now(),
        name,
        phone,
        tier: "SILVER",
        points: 0,
        totalSpent: 0,
        visitCount: 0
      });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderCrmMembersView();
    },

    saveLoyaltyConfig() {
      const st = getCoreAppState();
      if (!st) return;
      st.loyaltyConfig = {
        earnRupiahPerPoint: Math.max(100, Number(document.getElementById("inp-loyalty-earn-rp")?.value || 10000)),
        redeemPointValueRupiah: Math.max(1, Number(document.getElementById("inp-loyalty-redeem-rp")?.value || 500)),
        minRedeemPoints: Math.max(1, Number(document.getElementById("inp-loyalty-min-pts")?.value || 10))
      };
      persistCoreStateToCloud();
      renderCrmMembersView();
      if (typeof showToast === "function") showToast("Pengaturan konversi poin loyalty tersimpan!", "success");
    },

    openEditMemberModal(memberId) {
      const st = getCoreAppState();
      const m = (st?.members || []).find((x) => String(x.id) === String(memberId));
      if (!m || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">✏️ Edit Member &amp; Saldo Poin</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nama Lengkap</label>
              <input id="edit-crm-name" type="text" value="${escapeHtml(m.name)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">No. WhatsApp</label>
              <input id="edit-crm-phone" type="text" value="${escapeHtml(m.phone || "")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="font-bold block mb-1">Tier</label>
                <select id="edit-crm-tier" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <option value="SILVER" ${m.tier === "SILVER" ? "selected" : ""}>SILVER</option>
                  <option value="GOLD" ${m.tier === "GOLD" ? "selected" : ""}>GOLD</option>
                  <option value="PLATINUM" ${m.tier === "PLATINUM" ? "selected" : ""}>PLATINUM</option>
                </select>
              </div>
              <div>
                <label class="font-bold block mb-1">Saldo Poin</label>
                <input id="edit-crm-points" type="number" value="${Number(m.points || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="window.fnbActions.saveEditedMember('${escapeHtml(m.id)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Perubahan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveEditedMember(memberId) {
      const st = getCoreAppState();
      const m = (st?.members || []).find((x) => String(x.id) === String(memberId));
      if (!m) return;
      m.name = document.getElementById("edit-crm-name")?.value.trim() || m.name;
      m.phone = document.getElementById("edit-crm-phone")?.value.trim() || m.phone;
      m.tier = document.getElementById("edit-crm-tier")?.value || m.tier;
      m.points = Math.max(0, Number(document.getElementById("edit-crm-points")?.value || 0));
      persistCoreStateToCloud();
      if (typeof closeModal === "function") closeModal();
      renderCrmMembersView();
      if (typeof showToast === "function") showToast("Data member berhasil diperbarui!", "success");
    },

    openPosPointRedeemModal() {
      const st = getCoreAppState();
      const members = st?.members || [];
      const cfg = st?.loyaltyConfig || { redeemPointValueRupiah: 500, minRedeemPoints: 10 };
      if (!members.length) {
        if (typeof showToast === "function") showToast("Belum ada member terdaftar.", "warning");
        return;
      }
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">🎁 Tukar Poin Loyalty Member</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg">✕</button>
          </div>
          <p class="text-[11px] text-slate-400">Konversi saat ini: <b>1 Poin = ${formatRupiah(cfg.redeemPointValueRupiah)}</b></p>
          <div class="space-y-3">
            <select id="redeem-member-id" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
              ${members.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${Number(m.points || 0)} poin)</option>`).join("")}
            </select>
            <input id="redeem-points-qty" type="number" min="1" value="${Number(cfg.minRedeemPoints || 10)}" placeholder="Jumlah poin ditukar" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="window.fnbActions.applyPointRedeemToCart()" class="px-4 py-2 rounded-xl bg-purple-600 text-white font-extrabold cursor-pointer">Terapkan Potongan Poin</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    applyPointRedeemToCart() {
      const st = getCoreAppState();
      const memberId = document.getElementById("redeem-member-id")?.value;
      const pts = Number(document.getElementById("redeem-points-qty")?.value || 0);
      const member = (st?.members || []).find((m) => String(m.id) === String(memberId));
      const cfg = st?.loyaltyConfig || { redeemPointValueRupiah: 500 };
      if (!member || pts <= 0 || pts > Number(member.points || 0)) {
        if (typeof showToast === "function") showToast("Jumlah poin tidak mencukupi!", "warning");
        return;
      }
      const discountRp = pts * Number(cfg.redeemPointValueRupiah || 500);
      fnbState.selectedMemberId = member.id;
      fnbState.redeemPointsUsed = pts;

      const targetCart = typeof cart !== "undefined" ? cart : window.cart;
      if (Array.isArray(targetCart)) {
        targetCart.push({
          id: "REDEEM-" + Date.now(),
          name: `Potongan Poin (${member.name} - ${pts} pts)`,
          price: -discountRp,
          qty: 1
        });
      }
      if (typeof closeModal === "function") closeModal();
      rerenderPosScreen();
      if (typeof showToast === "function") showToast(`Potongan ${formatRupiah(discountRp)} diterapkan ke keranjang!`, "success");
    },

    openAddVoucherModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">+ Buat Voucher / Promo Baru</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Kode Voucher</label>
              <input id="inp-voucher-code" type="text" placeholder="Contoh: PROMO15" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono uppercase" />
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="font-bold block mb-1">Tipe Diskon</label>
                <select id="inp-voucher-type" onchange="const mx=document.getElementById('wrap-voucher-max');if(mx)mx.classList.toggle('hidden',this.value!=='PERCENT');" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <option value="FIXED">Nominal (Rp)</option>
                  <option value="PERCENT">Persentase (%)</option>
                </select>
              </div>
              <div>
                <label class="font-bold block mb-1">Nilai Diskon</label>
                <input id="inp-voucher-amount" type="number" placeholder="10000 atau 15" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div id="wrap-voucher-max" class="hidden">
              <label class="font-bold block mb-1">Maksimal Potongan (Rp) — khusus %</label>
              <input id="inp-voucher-max" type="number" value="0" placeholder="0 = tanpa batas" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="font-bold block mb-1">Min. Belanja (Rp)</label>
                <input id="inp-voucher-min" type="number" value="0" placeholder="Misal: 50000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="font-bold block mb-1">Kuota Pemakaian</label>
                <input id="inp-voucher-quota" type="number" min="1" value="1" placeholder="Misal: 50" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div>
              <label class="font-bold block mb-1">Masa Aktif (Berlaku Sampai)</label>
              <input id="inp-voucher-valid-until" type="date" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              <p class="text-[10px] text-slate-400 mt-1">Kosongkan jika voucher berlaku tanpa batas waktu.</p>
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveNewVoucher()" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold cursor-pointer">Simpan Voucher</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewVoucher() {
      const code = document.getElementById("inp-voucher-code")?.value.trim().toUpperCase();
      const discountType = document.getElementById("inp-voucher-type")?.value || "FIXED";
      const val = Number(document.getElementById("inp-voucher-amount")?.value || 0);
      const maxDiscount = Math.max(0, Number(document.getElementById("inp-voucher-max")?.value || 0));
      const minPurchase = Math.max(0, Number(document.getElementById("inp-voucher-min")?.value || 0));
      const quota = Math.max(1, Number(document.getElementById("inp-voucher-quota")?.value || 1));
      const validUntil = document.getElementById("inp-voucher-valid-until")?.value.trim() || "";
      if (!code || val <= 0) {
        if (typeof showToast === "function") showToast("Kode dan nilai diskon wajib diisi!", "warning");
        return;
      }
      if (discountType === "PERCENT" && val > 100) {
        if (typeof showToast === "function") showToast("Diskon persentase maksimal 100%!", "warning");
        return;
      }
      const st = getCoreAppState();
      if (!Array.isArray(st.vouchers)) st.vouchers = [];
      st.vouchers.unshift({
        id: "VCR-" + Date.now(),
        code,
        discountType,
        discountValue: val,
        discountAmount: discountType === "FIXED" ? val : maxDiscount || val,
        maxDiscount,
        minPurchase,
        quota,
        usedCount: 0,
        validUntil,
        used: false
      });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
      if (typeof showToast === "function") showToast(`Voucher ${code} berhasil dibuat!`, "success");
    },

    openEditVoucherModal(voucherId) {
      const st = getCoreAppState();
      const v = (st?.vouchers || []).find((x) => String(x.id) === String(voucherId));
      if (!v || typeof openModal !== "function") return;
      const dType = String(v.discountType || "FIXED").toUpperCase();
      const dVal = Number(v.discountValue ?? v.discountAmount ?? 0);
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">✏️ Edit Voucher</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Kode Voucher</label>
              <input id="edit-voucher-code" type="text" value="${escapeHtml(v.code)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono uppercase" />
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="font-bold block mb-1">Tipe Diskon</label>
                <select id="edit-voucher-type" onchange="const mx=document.getElementById('wrap-edit-voucher-max');if(mx)mx.classList.toggle('hidden',this.value!=='PERCENT');" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <option value="FIXED" ${dType === "FIXED" ? "selected" : ""}>Nominal (Rp)</option>
                  <option value="PERCENT" ${dType === "PERCENT" ? "selected" : ""}>Persentase (%)</option>
                </select>
              </div>
              <div>
                <label class="font-bold block mb-1">Nilai Diskon</label>
                <input id="edit-voucher-amount" type="number" value="${dVal}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div id="wrap-edit-voucher-max" class="${dType === "PERCENT" ? "" : "hidden"}">
              <label class="font-bold block mb-1">Maksimal Potongan (Rp)</label>
              <input id="edit-voucher-max" type="number" value="${Number(v.maxDiscount || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div class="grid grid-cols-3 gap-2">
              <div>
                <label class="font-bold block mb-1">Min. Belanja</label>
                <input id="edit-voucher-min" type="number" value="${Number(v.minPurchase || 0)}" class="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="font-bold block mb-1">Kuota</label>
                <input id="edit-voucher-quota" type="number" min="1" value="${getVoucherQuota(v)}" class="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="font-bold block mb-1">Terpakai</label>
                <input id="edit-voucher-used-count" type="number" min="0" value="${getVoucherUsedCount(v)}" class="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div>
              <label class="font-bold block mb-1">Masa Aktif (Berlaku Sampai)</label>
              <input id="edit-voucher-valid-until" type="date" value="${escapeHtml(v.validUntil || "")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveEditedVoucher('${escapeHtml(v.id)}')" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold cursor-pointer">Simpan Perubahan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveEditedVoucher(voucherId) {
      const st = getCoreAppState();
      const v = (st?.vouchers || []).find((x) => String(x.id) === String(voucherId));
      if (!v) return;
      const code = document.getElementById("edit-voucher-code")?.value.trim().toUpperCase();
      const discountType = document.getElementById("edit-voucher-type")?.value || "FIXED";
      const val = Number(document.getElementById("edit-voucher-amount")?.value || 0);
      if (!code || val <= 0) return;
      if (discountType === "PERCENT" && val > 100) {
        if (typeof showToast === "function") showToast("Diskon persentase maksimal 100%!", "warning");
        return;
      }
      const maxDiscount = Math.max(0, Number(document.getElementById("edit-voucher-max")?.value || 0));
      const minPurchase = Math.max(0, Number(document.getElementById("edit-voucher-min")?.value || 0));
      const quota = Math.max(1, Number(document.getElementById("edit-voucher-quota")?.value || 1));
      const usedCount = Math.max(0, Number(document.getElementById("edit-voucher-used-count")?.value || 0));

      v.code = code;
      v.discountType = discountType;
      v.discountValue = val;
      v.discountAmount = discountType === "FIXED" ? val : maxDiscount || val;
      v.maxDiscount = maxDiscount;
      v.minPurchase = minPurchase;
      v.quota = quota;
      v.usedCount = usedCount;
      v.used = usedCount >= quota;
      v.validUntil = document.getElementById("edit-voucher-valid-until")?.value.trim() || "";
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
      if (typeof showToast === "function") showToast(`Voucher ${v.code} berhasil diperbarui!`, "success");
    },

    confirmDeleteVoucher(voucherId) {
      const st = getCoreAppState();
      const v = (st?.vouchers || []).find((x) => String(x.id) === String(voucherId));
      if (!v || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black text-rose-500">🗑️ Hapus Voucher?</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <p>Yakin ingin menghapus voucher <b class="font-mono">${escapeHtml(v.code)}</b>?</p>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.deleteVoucher('${escapeHtml(v.id)}')" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">Ya, Hapus</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    deleteVoucher(voucherId) {
      const st = getCoreAppState();
      if (!st || !Array.isArray(st.vouchers)) return;
      st.vouchers = st.vouchers.filter((x) => String(x.id) !== String(voucherId));
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
      if (typeof showToast === "function") showToast("Voucher berhasil dihapus.", "success");
    },

    openApplyVoucherModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">🎟️ Gunakan Kode Voucher</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <input id="inp-use-voucher-code" type="text" placeholder="Masukkan kode voucher..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono uppercase" />
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.applyVoucherToCart()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">Gunakan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    applyVoucherToCart() {
      const code = document.getElementById("inp-use-voucher-code")?.value.trim().toUpperCase();
      const targetCart = typeof cart !== "undefined" ? cart : window.cart;
      if (!Array.isArray(targetCart) || !targetCart.length) {
        if (typeof showToast === "function") showToast("Keranjang masih kosong!", "warning");
        return;
      }
      if (targetCart.some((it) => it.isVoucherLine && String(it.voucherCode) === code)) {
        if (typeof showToast === "function") showToast(`Voucher ${code} sudah terpasang di keranjang!`, "warning");
        return;
      }
      const st = getCoreAppState();
      const v = (st?.vouchers || []).find((x) => x.code === code);
      if (!v) {
        if (typeof showToast === "function") showToast("Voucher tidak ditemukan!", "warning");
        return;
      }
      if (isVoucherExhausted(v)) {
        if (typeof showToast === "function") showToast(`Kuota voucher ${v.code} sudah habis (${getVoucherUsedCount(v)}/${getVoucherQuota(v)})!`, "warning");
        return;
      }
      if (isPromoExpired(v.validUntil)) {
        if (typeof showToast === "function") {
          showToast(`Voucher ${v.code} sudah kadaluarsa (${formatPromoDate(v.validUntil)})!`, "warning");
        }
        return;
      }
      const cartSubtotal = targetCart.reduce((s, it) => {
        const p = Number(it.price || 0);
        return p > 0 ? s + p * Number(it.qty || 1) : s;
      }, 0);
      const minReq = Number(v.minPurchase || 0);
      if (cartSubtotal < minReq) {
        if (typeof showToast === "function") {
          showToast(`Minimal belanja ${formatRupiah(minReq)} untuk memakai voucher ${v.code}!`, "warning");
        }
        return;
      }

      const discountRp = computeVoucherDiscount(v, cartSubtotal);
      if (discountRp <= 0) return;

      v.usedCount = getVoucherUsedCount(v) + 1;
      v.used = v.usedCount >= getVoucherQuota(v);

      targetCart.push({
        id: `${v.id}-${Date.now()}`,
        name: `Voucher ${v.code}${String(v.discountType).toUpperCase() === "PERCENT" ? ` (${v.discountValue}%)` : ""}`,
        price: -discountRp,
        qty: 1,
        isVoucherLine: true,
        voucherCode: v.code
      });

      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      rerenderPosScreen();
      if (typeof showToast === "function") showToast(`Voucher ${v.code} (-${formatRupiah(discountRp)}) berhasil dipakai!`, "success");
    },

    openAddBundleModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">+ Buat Paket Combo Menu</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nama Paket</label>
              <input id="inp-bundle-name" type="text" placeholder="Contoh: Paket Kopi + Croissant" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">Isi Paket / Deskripsi</label>
              <input id="inp-bundle-desc" type="text" placeholder="Contoh: 1 Es Kopi Susu + 1 Butter Croissant" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">Harga Paket (Rp)</label>
              <input id="inp-bundle-price" type="number" placeholder="Contoh: 45000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="font-bold block mb-1">Masa Aktif (Berlaku Sampai)</label>
              <input id="inp-bundle-valid-until" type="date" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              <p class="text-[10px] text-slate-400 mt-1">Kosongkan jika paket berlaku tanpa batas waktu.</p>
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveNewBundle()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Paket</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewBundle() {
      const name = document.getElementById("inp-bundle-name")?.value.trim();
      const itemsDesc = document.getElementById("inp-bundle-desc")?.value.trim() || "";
      const price = Number(document.getElementById("inp-bundle-price")?.value || 0);
      const validUntil = document.getElementById("inp-bundle-valid-until")?.value.trim() || "";
      if (!name || price <= 0) {
        if (typeof showToast === "function") showToast("Nama dan harga paket wajib diisi!", "warning");
        return;
      }
      const st = getCoreAppState();
      if (!Array.isArray(st.comboBundles)) st.comboBundles = [];
      st.comboBundles.unshift({ id: "BND-" + Date.now(), name, itemsDesc, price, validUntil });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
      if (typeof showToast === "function") showToast(`Paket "${name}" berhasil dibuat!`, "success");
    },

    openEditBundleModal(bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => String(x.id) === String(bundleId));
      if (!b || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">✏️ Edit Paket Combo</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nama Paket</label>
              <input id="edit-bundle-name" type="text" value="${escapeHtml(b.name)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">Isi Paket / Deskripsi</label>
              <input id="edit-bundle-desc" type="text" value="${escapeHtml(b.itemsDesc || "")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">Harga Paket (Rp)</label>
              <input id="edit-bundle-price" type="number" value="${Number(b.price || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="font-bold block mb-1">Masa Aktif (Berlaku Sampai)</label>
              <input id="edit-bundle-valid-until" type="date" value="${escapeHtml(b.validUntil || "")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveEditedBundle('${escapeHtml(b.id)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Perubahan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveEditedBundle(bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => String(x.id) === String(bundleId));
      if (!b) return;
      const name = document.getElementById("edit-bundle-name")?.value.trim();
      const price = Number(document.getElementById("edit-bundle-price")?.value || 0);
      if (!name || price <= 0) return;
      b.name = name;
      b.itemsDesc = document.getElementById("edit-bundle-desc")?.value.trim() || "";
      b.price = price;
      b.validUntil = document.getElementById("edit-bundle-valid-until")?.value.trim() || "";
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
      if (typeof showToast === "function") showToast(`Paket "${b.name}" berhasil diperbarui!`, "success");
    },

    confirmDeleteBundle(bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => String(x.id) === String(bundleId));
      if (!b || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black text-rose-500">🗑️ Hapus Paket Combo?</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <p>Yakin ingin menghapus paket <b>${escapeHtml(b.name)}</b>?</p>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.deleteBundle('${escapeHtml(b.id)}')" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">Ya, Hapus</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    deleteBundle(bundleId) {
      const st = getCoreAppState();
      if (!st || !Array.isArray(st.comboBundles)) return;
      st.comboBundles = st.comboBundles.filter((x) => String(x.id) !== String(bundleId));
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
      if (typeof showToast === "function") showToast("Paket combo berhasil dihapus.", "success");
    },

    addBundleToPosCart(bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => x.id === bundleId);
      if (!b) return;
      if (isPromoExpired(b.validUntil)) {
        if (typeof showToast === "function") {
          showToast(`Paket "${b.name}" sudah kadaluarsa (${formatPromoDate(b.validUntil)})!`, "warning");
        }
        return;
      }
      const targetCart = typeof cart !== "undefined" ? cart : window.cart;
      if (Array.isArray(targetCart)) {
        targetCart.push({ id: b.id, name: b.name, price: b.price, qty: 1 });
      }
      fnbState.isAddonViewActive = false;
      if (typeof switchModule === "function") switchModule("pos");
      rerenderPosScreen();
      if (typeof showToast === "function") showToast(`Paket "${b.name}" ditambahkan ke kasir!`, "success");
    },

    onOpnameProductChange() {
      const st = getCoreAppState();
      const prodId = document.getElementById("opname-prod-id")?.value;
      const prod = (st?.products || []).find((p) => String(p.id) === String(prodId));
      const infoEl = document.getElementById("opname-selected-info");
      if (infoEl && prod) {
        infoEl.innerHTML = `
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
      this.previewOpnameDiff();
    },

    previewOpnameDiff() {
      const st = getCoreAppState();
      const prodId = document.getElementById("opname-prod-id")?.value;
      const rawActual = document.getElementById("opname-actual-qty")?.value;
      const previewEl = document.getElementById("opname-diff-preview");
      if (!previewEl) return;
      if (rawActual === "" || rawActual === null || rawActual === undefined) {
        previewEl.textContent = "";
        return;
      }
      const prod = (st?.products || []).find((p) => String(p.id) === String(prodId));
      if (!prod) return;
      const diff = Number(rawActual) - Number(prod.stock || 0);
      previewEl.textContent = `Selisih: ${diff > 0 ? "+" : ""}${diff}`;
      previewEl.className = `ml-1 font-mono text-[10px] font-black ${
        diff < 0 ? "text-rose-500" : diff > 0 ? "text-emerald-500" : "text-slate-400"
      }`;
    },

    scanOpnameBarcode(explicitCode) {
      const inp = document.getElementById("opname-barcode-input");
      const keyword = String(explicitCode ?? inp?.value ?? "").trim().toLowerCase();
      if (!keyword) return;

      const st = getCoreAppState();
      const products = st?.products || [];
      const found =
        products.find(
          (p) =>
            String(p.barcode || "").trim().toLowerCase() === keyword ||
            String(p.sku || "").trim().toLowerCase() === keyword ||
            String(p.id || "").trim().toLowerCase() === keyword
        ) || products.find((p) => String(p.name || "").toLowerCase().includes(keyword));

      if (!found) {
        if (typeof showToast === "function") showToast(`Produk dengan barcode "${keyword}" tidak ditemukan.`, "warning");
        return;
      }

      const sel = document.getElementById("opname-prod-id");
      if (sel) sel.value = String(found.id);
      this.onOpnameProductChange();
      if (inp) inp.value = "";
      const qtyInp = document.getElementById("opname-actual-qty");
      if (qtyInp) {
        qtyInp.value = "";
        qtyInp.focus();
      }
      if (typeof showToast === "function") {
        showToast(`Ditemukan: ${found.name} (Stok Sistem: ${Number(found.stock || 0)})`, "success");
      }
    },

    async openOpnameCameraScanner() {
      if (typeof openModal !== "function") return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (typeof showToast === "function") {
          showToast("Kamera tidak didukung di browser ini. Gunakan scanner Bluetooth/USB atau ketik manual.", "warning");
        }
        return;
      }
      if (!("BarcodeDetector" in window)) {
        if (typeof showToast === "function") {
          showToast("Browser ini belum mendukung BarcodeDetector kamera. Gunakan Chrome Android atau scanner Bluetooth/USB.", "warning");
        }
        return;
      }

      openModal(
        `
        <div class="p-5 space-y-3 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <h3 class="text-sm font-black">📷 Scan Barcode Produk via Kamera HP</h3>
            <button type="button" onclick="window.fnbActions.closeOpnameCameraScanner()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <video id="opname-scanner-video" autoplay playsinline muted class="w-full h-64 rounded-2xl bg-black object-cover"></video>
          <p class="text-[11px] text-slate-400 text-center">Arahkan kamera ke barcode produk. Stok sistem akan muncul otomatis.</p>
        </div>
      `,
        "max-w-sm"
      );

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        fnbState._opnameStream = stream;
        const videoEl = document.getElementById("opname-scanner-video");
        if (!videoEl) {
          this.closeOpnameCameraScanner();
          return;
        }
        videoEl.srcObject = stream;
        const detector = new window.BarcodeDetector({
          formats: ["ean_13", "ean_8", "code_128", "code_39", "upc_a", "upc_e", "qr_code"]
        });

        fnbState._opnameScanTimer = setInterval(async () => {
          const liveVideo = document.getElementById("opname-scanner-video");
          if (!liveVideo) {
            this.closeOpnameCameraScanner();
            return;
          }
          try {
            const barcodes = await detector.detect(liveVideo);
            if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
              const scannedCode = barcodes[0].rawValue;
              this.closeOpnameCameraScanner();
              this.scanOpnameBarcode(scannedCode);
            }
          } catch (e) {}
        }, 350);
      } catch (e) {
        this.closeOpnameCameraScanner();
        if (typeof showToast === "function") showToast("Izin kamera ditolak atau tidak tersedia.", "warning");
      }
    },

    closeOpnameCameraScanner() {
      if (fnbState._opnameScanTimer) {
        clearInterval(fnbState._opnameScanTimer);
        fnbState._opnameScanTimer = null;
      }
      if (fnbState._opnameStream) {
        fnbState._opnameStream.getTracks().forEach((tr) => tr.stop());
        fnbState._opnameStream = null;
      }
      if (typeof closeModal === "function") closeModal();
    },

    submitQuickStockOpname() {
      const st = getCoreAppState();
      const prodId = document.getElementById("opname-prod-id")?.value;
      const rawActual = document.getElementById("opname-actual-qty")?.value;
      if (rawActual === "" || rawActual === null || rawActual === undefined) {
        if (typeof showToast === "function") showToast("Isi jumlah stok fisik aktual terlebih dahulu!", "warning");
        return;
      }
      const actualQty = Number(rawActual);
      const prod = (st?.products || []).find((p) => String(p.id) === String(prodId));
      if (!prod || isNaN(actualQty)) return;
      const systemQty = Number(prod.stock || 0);
      const diff = actualQty - systemQty;
      prod.stock = actualQty;
      if (!Array.isArray(st.stockOpnameLogs)) st.stockOpnameLogs = [];
      st.stockOpnameLogs.unshift({
        id: "OPN-" + Date.now(),
        date: new Date().toISOString(),
        productId: prod.id,
        productName: prod.name,
        systemQty,
        actualQty,
        diff
      });

      postStockOpnameAdjustmentJournal({ product: prod, diffQty: diff });

      persistCoreStateToCloud();
      syncProductsCatalogToCloud([prod]);
      updateSidebarBadges();
      renderQuickStockOpnameView();
      document.getElementById("opname-barcode-input")?.focus();
      if (typeof showToast === "function") showToast(`Stok "${prod.name}" diperbarui (Selisih: ${diff}).`, "success");
    },

    openAttendanceSelfieModal(type = "CLOCK_IN") {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">${type === "CLOCK_IN" ? "🟢 Absensi Masuk (Clock-In)" : "🔴 Absensi Pulang (Clock-Out)"}</h3>
            <button type="button" onclick="closeModal()" class="p-1 rounded-lg">✕</button>
          </div>
          <input id="inp-att-name" type="text" placeholder="Nama Kasir / Karyawan" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
          <input id="inp-att-photo" type="file" accept="image/*" capture="user" class="w-full text-[11px]" />
          <div class="flex justify-end gap-2">
            <button type="button" onclick="window.fnbActions.saveAttendanceSelfie('${escapeHtml(type)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Absensi</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveAttendanceSelfie(type) {
      const staffName = document.getElementById("inp-att-name")?.value.trim();
      if (!staffName) {
        if (typeof showToast === "function") showToast("Nama karyawan wajib diisi!", "warning");
        return;
      }
      const fileInput = document.getElementById("inp-att-photo");
      const file = fileInput?.files?.[0];
      const saveLog = (photoData) => {
        const st = getCoreAppState();
        if (!Array.isArray(st.attendanceLogs)) st.attendanceLogs = [];
        st.attendanceLogs.unshift({
          id: "ATT-" + Date.now(),
          staffName,
          type,
          photoData: photoData || "",
          timestamp: new Date().toISOString()
        });
        persistCoreStateToCloud();
        updateSidebarBadges();
        if (typeof closeModal === "function") closeModal();
        renderStaffAttendanceView();
        if (typeof showToast === "function") showToast(`Absensi ${type} ${staffName} berhasil dicatat!`, "success");
      };
      if (file) {
        const reader = new FileReader();
        reader.onload = () => saveLog(String(reader.result || ""));
        reader.readAsDataURL(file);
      } else {
        saveLog("");
      }
    },

    printProductBarcodeLabel(productId) {
      const st = getCoreAppState();
      const prod = (st?.products || []).find((p) => String(p.id) === String(productId));
      if (!prod) return;
      const code = String(prod.barcode || prod.sku || prod.id);
      const barcodeImg = `https://bwipjs-api.metafloor.com/?bcid=code128&text=${encodeURIComponent(code)}&scale=2&includetext`;
      const win = window.open("", "_blank", "width=420,height=320");
      if (!win) return;
      win.document.write(`
        <html><head><title>Label Rak - ${escapeHtml(prod.name)}</title></head>
        <body style="font-family:sans-serif;text-align:center;padding:16px;">
          <div style="border:2px dashed #0f172a;padding:12px;border-radius:12px;display:inline-block;">
            <div style="font-weight:800;font-size:14px;">${escapeHtml(prod.name)}</div>
            <div style="font-weight:900;font-size:20px;margin:4px 0;">${formatRupiah(prod.price)}</div>
            <img src="${barcodeImg}" onload="window.print()" style="max-width:220px;" />
          </div>
        </body></html>
      `);
      win.document.close();
    },

    openMenuMediaAndDivisionModal(productId) {
      const st = getCoreAppState();
      const prod = (st?.products || []).find((p) => String(p.id) === String(productId));
      if (!prod || typeof openModal !== "function") return;

      let pendingImageDataUrl = prod.imageUrl || "";
      let draftModifiers = Array.isArray(prod.modifiers)
        ? prod.modifiers.map((m) => ({ name: m.name || "", price: Number(m.price || 0) }))
        : [];
      let draftBom = Array.isArray(prod.bom)
        ? prod.bom.map((b) => ({
            materialId: b.materialId || b.ingredientId || b.id || "",
            name: b.name || "",
            qty: Number(b.qty ?? b.amount ?? 0),
            unit: b.unit || ""
          }))
        : [];
      const rawMaterials = Array.isArray(st?.rawMaterials) ? st.rawMaterials : [];

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-black">📸 Foto, Modifier, Resep BOM &amp; KDS</h3>
              <p class="text-[11px] text-slate-400">${escapeHtml(prod.name)}</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg">✕</button>
          </div>

          <div class="space-y-3 max-h-[70vh] overflow-y-auto pr-1">
            <div class="space-y-2">
              <label class="font-bold block">URL Gambar Menu / Upload Foto Produk</label>
              <input id="input-menu-image-url" type="text" value="${escapeHtml(
                prod.imageUrl || ""
              )}" placeholder="https://..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              <div class="flex items-center gap-3">
                <input id="input-menu-image-file" type="file" accept="image/*" class="text-[11px] flex-1" />
                <img id="preview-menu-image" src="${escapeHtml(prod.imageUrl || "")}" class="${prod.imageUrl ? "" : "hidden"} w-12 h-12 rounded-xl object-cover border border-slate-300 dark:border-slate-700 shrink-0" />
              </div>
            </div>

            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70 space-y-2">
              <div class="flex items-center justify-between">
                <label class="font-bold">✨ Modifier / Topping Menu (Opsional)</label>
                <button type="button" id="btn-add-modifier-row" class="px-2 py-1 rounded-lg bg-cyan-500/20 text-cyan-600 dark:text-cyan-300 text-[10px] font-extrabold cursor-pointer">
                  + Tambah Modifier
                </button>
              </div>
              <div id="modifier-rows-container" class="space-y-1.5"></div>
              <p class="text-[10px] text-slate-400">Contoh: Less Sugar (+0), Extra Shot (+5000), Pedas Level 3 (+0)</p>
            </div>

            <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70 space-y-2">
              <div class="flex items-center justify-between">
                <label class="font-bold">🥛 Resep Bahan Baku / BOM (Auto-Deduct Stok)</label>
                <button type="button" id="btn-add-bom-row" class="px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 text-[10px] font-extrabold cursor-pointer">
                  + Tambah Bahan
                </button>
              </div>
              <div id="bom-rows-container" class="space-y-1.5"></div>
              <p class="text-[10px] text-slate-400">Tambah daftar bahan di menu <b>Stock Opname Cepat → Bahan Baku</b> terlebih dahulu.</p>
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70">
              <div>
                <label class="font-bold block mb-1">Min. Qty Grosir</label>
                <input id="input-wholesale-min" type="number" value="${Number(prod.wholesaleMinQty || 0)}" placeholder="Misal: 10" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="font-bold block mb-1">Harga Grosir (Rp)</label>
                <input id="input-wholesale-price" type="number" value="${Number(prod.wholesalePrice || 0)}" placeholder="Misal: 9200" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="font-bold block mb-1">Satuan Beli (UoM)</label>
                <input id="input-uom-unit" type="text" value="${escapeHtml(prod.purchaseUnit || "Karton")}" placeholder="Karton/Dus" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              </div>
              <div>
                <label class="font-bold block mb-1">Isi per Satuan Beli</label>
                <input id="input-uom-qty" type="number" value="${Number(prod.uomConversion || 1)}" placeholder="12 atau 24" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>

            <div>
              <label class="font-bold block mb-1">Deskripsi Singkat Menu</label>
              <textarea id="input-menu-description" rows="2" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">${escapeHtml(
                prod.description || ""
              )}</textarea>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div class="flex flex-wrap items-center gap-2">
                <label class="text-[11px] font-extrabold text-slate-600 dark:text-slate-300">Divisi Bisnis:</label>
                <select id="input-menu-item-division" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-extrabold text-xs">
                  <option value="RETAIL" ${resolveProductDivision(prod) === "RETAIL" ? "selected" : ""}>🛒 Ritel (Barang Jadi - Tanpa KDS)</option>
                  <option value="FNB" ${resolveProductDivision(prod) === "FNB" ? "selected" : ""}>☕ F&amp;B Olahan (Resep BOM - Kirim ke KDS)</option>
                </select>
              </div>
              <div class="flex items-center gap-2">
                <label class="text-[11px] font-extrabold text-slate-600 dark:text-slate-300">Stasiun KDS:</label>
                <select id="input-menu-kds-station" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-extrabold text-xs">
                  <option value="KITCHEN" ${(prod.kdsStation || "KITCHEN") === "KITCHEN" ? "selected" : ""}>🍳 Kitchen (Dapur Utama)</option>
                  <option value="BAR" ${prod.kdsStation === "BAR" ? "selected" : ""}>🍹 Bar / Barista (Minuman)</option>
                  <option value="PASTRY" ${prod.kdsStation === "PASTRY" ? "selected" : ""}>🥐 Pastry / Dessert</option>
                </select>
              </div>
              <label class="inline-flex items-center gap-2 font-bold cursor-pointer">
                <input type="checkbox" id="input-menu-best-seller" ${prod.isBestSeller ? "checked" : ""} class="accent-amber-500 w-4 h-4" />
                <span>Favorit (Best Seller)</span>
              </label>
              <button type="button" id="btn-save-menu-media" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 font-extrabold shadow cursor-pointer">Simpan Pengaturan</button>
            </div>
          </div>
        </div>
      `,
        "max-w-lg"
      );

      const urlInp = document.getElementById("input-menu-image-url");
      const fileInp = document.getElementById("input-menu-image-file");
      const previewImg = document.getElementById("preview-menu-image");
      if (urlInp) {
        urlInp.oninput = (e) => {
          pendingImageDataUrl = String(e.target.value || "").trim();
          if (previewImg) {
            previewImg.src = pendingImageDataUrl;
            previewImg.classList.toggle("hidden", !pendingImageDataUrl);
          }
        };
      }
      if (fileInp) {
        fileInp.onchange = (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = () => {
            pendingImageDataUrl = String(reader.result || "");
            if (urlInp) urlInp.value = pendingImageDataUrl;
            if (previewImg) {
              previewImg.src = pendingImageDataUrl;
              previewImg.classList.remove("hidden");
            }
          };
          reader.readAsDataURL(f);
        };
      }

      const modContainer = document.getElementById("modifier-rows-container");
      const renderModifierRows = () => {
        if (!modContainer) return;
        if (!draftModifiers.length) {
          modContainer.innerHTML = `<div class="text-[10px] text-slate-400 italic">Belum ada modifier untuk menu ini.</div>`;
          return;
        }
        modContainer.innerHTML = draftModifiers
          .map(
            (m, idx) => `
            <div class="flex items-center gap-2">
              <input type="text" data-mod-name="${idx}" value="${escapeHtml(m.name)}" placeholder="Nama (mis: Extra Shot)" class="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              <input type="number" data-mod-price="${idx}" value="${Number(m.price || 0)}" placeholder="+Harga" class="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              <button type="button" data-mod-del="${idx}" class="px-2 py-1.5 rounded-lg bg-rose-500/15 text-rose-500 font-bold cursor-pointer">✕</button>
            </div>
          `
          )
          .join("");

        modContainer.querySelectorAll("[data-mod-name]").forEach((inp) => {
          inp.oninput = (e) => (draftModifiers[Number(inp.dataset.modName)].name = e.target.value);
        });
        modContainer.querySelectorAll("[data-mod-price]").forEach((inp) => {
          inp.oninput = (e) => (draftModifiers[Number(inp.dataset.modPrice)].price = Number(e.target.value || 0));
        });
        modContainer.querySelectorAll("[data-mod-del]").forEach((btn) => {
          btn.onclick = () => {
            draftModifiers.splice(Number(btn.dataset.modDel), 1);
            renderModifierRows();
          };
        });
      };
      renderModifierRows();

      document.getElementById("btn-add-modifier-row")?.addEventListener("click", () => {
        draftModifiers.push({ name: "", price: 0 });
        renderModifierRows();
      });

      const bomContainer = document.getElementById("bom-rows-container");
      const renderBomRows = () => {
        if (!bomContainer) return;
        if (!draftBom.length) {
          bomContainer.innerHTML = `<div class="text-[10px] text-slate-400 italic">Belum ada resep BOM untuk menu ini.</div>`;
          return;
        }
        bomContainer.innerHTML = draftBom
          .map(
            (b, idx) => `
            <div class="flex items-center gap-2">
              <select data-bom-mat="${idx}" class="flex-1 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                <option value="">-- Pilih Bahan --</option>
                ${rawMaterials
                  .map(
                    (rm) =>
                      `<option value="${escapeHtml(rm.id)}" ${String(b.materialId) === String(rm.id) ? "selected" : ""}>${escapeHtml(rm.name)} (${escapeHtml(rm.unit || "")})</option>`
                  )
                  .join("")}
              </select>
              <input type="number" step="0.01" data-bom-qty="${idx}" value="${Number(b.qty || 0)}" placeholder="Qty" class="w-20 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              <button type="button" data-bom-del="${idx}" class="px-2 py-1.5 rounded-lg bg-rose-500/15 text-rose-500 font-bold cursor-pointer">✕</button>
            </div>
          `
          )
          .join("");
        bomContainer.querySelectorAll("[data-bom-mat]").forEach((sel) => {
          sel.onchange = (e) => {
            const i = Number(sel.dataset.bomMat);
            const mat = rawMaterials.find((rm) => String(rm.id) === String(e.target.value));
            draftBom[i].materialId = e.target.value;
            draftBom[i].name = mat?.name || "";
            draftBom[i].unit = mat?.unit || "";
          };
        });
        bomContainer.querySelectorAll("[data-bom-qty]").forEach((inp) => {
          inp.oninput = (e) => {
            draftBom[Number(inp.dataset.bomQty)].qty = Number(e.target.value || 0);
          };
        });
        bomContainer.querySelectorAll("[data-bom-del]").forEach((btn) => {
          btn.onclick = () => {
            draftBom.splice(Number(btn.dataset.bomDel), 1);
            renderBomRows();
          };
        });
      };
      renderBomRows();

      document.getElementById("btn-add-bom-row")?.addEventListener("click", () => {
        draftBom.push({ materialId: "", name: "", qty: 1, unit: "" });
        renderBomRows();
      });

      const saveMediaBtn = document.getElementById("btn-save-menu-media");
      if (saveMediaBtn) {
        saveMediaBtn.onclick = () => {
          prod.imageUrl = pendingImageDataUrl;
          prod.description = document.getElementById("input-menu-description")?.value.trim() || "";
          prod.itemDivision = document.getElementById("input-menu-item-division")?.value || "RETAIL";
          prod.kdsStation = document.getElementById("input-menu-kds-station")?.value || "KITCHEN";
          prod.isBestSeller = Boolean(document.getElementById("input-menu-best-seller")?.checked);
          prod.wholesaleMinQty = Number(document.getElementById("input-wholesale-min")?.value || 0);
          prod.wholesalePrice = Number(document.getElementById("input-wholesale-price")?.value || 0);
          prod.purchaseUnit = document.getElementById("input-uom-unit")?.value.trim() || "Karton";
          prod.uomConversion = Math.max(1, Number(document.getElementById("input-uom-qty")?.value || 1));
          prod.modifiers = draftModifiers
            .map((m) => ({ name: String(m.name || "").trim(), price: Math.max(0, Number(m.price || 0)) }))
            .filter((m) => m.name.length > 0);
          prod.bom = draftBom
            .filter((b) => b.materialId && Number(b.qty || 0) > 0)
            .map((b) => ({ materialId: b.materialId, name: b.name, qty: Number(b.qty), unit: b.unit }));

          persistCoreStateToCloud();
          syncProductsCatalogToCloud([prod]);
          rerenderPosScreen();
          if (typeof showToast === "function") {
            showToast(`Pengaturan "${prod.name}" (Foto, Modifier, BOM & UoM) tersimpan & disinkron ke QR!`, "success");
          }
          if (typeof closeModal === "function") closeModal();
        };
      }
    },

    // ==================== 1. SINKRON KATALOG QR MANUAL ====================
    async syncProductsCatalogNow() {
      if (typeof showToast === "function") showToast("Menyinkronkan katalog menu ke Supabase...", "info");
      const res = await syncProductsCatalogToCloud();
      if (typeof showToast === "function") {
        if (res.ok) {
          showToast(`✅ ${res.count} menu berhasil disinkronkan ke QR Self-Order Cloud!`, "success");
        } else {
          showToast(`⚠️ Gagal sinkron katalog: ${res.reason}`, "warning");
        }
      }
    },

    // ==================== 2. PRE-BILL, DISKON PER ITEM & CHECKER ====================
    openPreBillModal(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill || typeof openModal !== "function") return;
      fnbState.activePreBillId = bill.id;
      const st = getCoreAppState();
      const defaultTax = Number(bill.tax_pct ?? st?.config?.taxRate ?? 0);
      const defaultSvc = Number(bill.service_pct ?? st?.config?.serviceRate ?? 0);
      const items = bill.items_json || [];

      openModal(
        `
        <div class="p-5 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-black">🧾 Pre-Bill, Diskon &amp; Checker — Meja ${escapeHtml(bill.table_number)}</h3>
              <p class="text-[11px] text-slate-400">Atur diskon per item atau persen sebelum dicetak untuk tamu.</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>

          <div class="space-y-2 max-h-56 overflow-y-auto pr-1">
            ${items
              .map(
                (it, idx) => `
              <div class="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 space-y-1.5">
                <div class="flex justify-between font-extrabold">
                  <span>${escapeHtml(it.name)} x${Number(it.qty || 1)}</span>
                  <span class="font-mono">${formatRupiah(Number(it.price || 0) * Number(it.qty || 1))}</span>
                </div>
                <div class="flex items-center gap-2">
                  <span class="text-[10px] text-slate-400">Diskon Item:</span>
                  <select id="pb-item-dtype-${idx}" onchange="window.fnbActions.recalcPreBill()" class="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]">
                    <option value="NONE" ${!it.discountType || it.discountType === "NONE" ? "selected" : ""}>Tanpa Diskon</option>
                    <option value="PERCENT" ${it.discountType === "PERCENT" ? "selected" : ""}>Persen (%)</option>
                    <option value="FIXED" ${it.discountType === "FIXED" ? "selected" : ""}>Nominal (Rp)</option>
                  </select>
                  <input id="pb-item-dval-${idx}" type="number" min="0" value="${Number(it.discountValue || 0)}" oninput="window.fnbActions.recalcPreBill()" class="w-24 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]" />
                </div>
              </div>
            `
              )
              .join("")}
          </div>

          <div class="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60">
            <div>
              <label class="block font-bold mb-1">Diskon Total Bill</label>
              <div class="flex gap-1.5">
                <select id="pb-bill-dtype" onchange="window.fnbActions.recalcPreBill()" class="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <option value="NONE" ${!bill.discount_type || bill.discount_type === "NONE" ? "selected" : ""}>None</option>
                  <option value="PERCENT" ${bill.discount_type === "PERCENT" ? "selected" : ""}>%</option>
                  <option value="FIXED" ${bill.discount_type === "FIXED" ? "selected" : ""}>Rp</option>
                </select>
                <input id="pb-bill-dval" type="number" min="0" value="${Number(bill.discount_value || 0)}" oninput="window.fnbActions.recalcPreBill()" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-1.5">
              <div>
                <label class="block font-bold mb-1">Service %</label>
                <input id="pb-svc-pct" type="number" min="0" step="0.5" value="${defaultSvc}" oninput="window.fnbActions.recalcPreBill()" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="block font-bold mb-1">PB1/PPN %</label>
                <input id="pb-tax-pct" type="number" min="0" step="0.5" value="${defaultTax}" oninput="window.fnbActions.recalcPreBill()" class="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
          </div>

          <div id="pb-summary-box" class="p-3 rounded-xl bg-navy-900 text-slate-100 space-y-1 text-xs font-mono"></div>

          <div class="flex flex-wrap justify-end gap-2 pt-1">
            <button type="button" onclick="window.fnbActions.savePreBillDiscounts('${escapeHtml(bill.id)}')" class="px-3.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-extrabold cursor-pointer">💾 Simpan</button>
            <button type="button" onclick="window.fnbActions.printKitchenChecker('${escapeHtml(bill.id)}')" class="px-3.5 py-2 rounded-xl bg-amber-500 text-navy-950 font-black cursor-pointer">🍳 Checker Dapur</button>
            <button type="button" onclick="window.fnbActions.printPreBillReceipt('${escapeHtml(bill.id)}')" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-black cursor-pointer">🖨️ Cetak Pre-Bill</button>
          </div>
        </div>
      `,
        "max-w-lg"
      );
      this.recalcPreBill();
    },

    recalcPreBill() {
      const bill = fnbState.openBills.find((b) => b.id === fnbState.activePreBillId);
      const box = document.getElementById("pb-summary-box");
      if (!bill || !box) return;
      const clone = JSON.parse(JSON.stringify(bill));
      (clone.items_json || []).forEach((it, idx) => {
        it.discountType = document.getElementById(`pb-item-dtype-${idx}`)?.value || "NONE";
        it.discountValue = Number(document.getElementById(`pb-item-dval-${idx}`)?.value || 0);
      });
      const tot = computeBillTotals(clone, {
        discountType: document.getElementById("pb-bill-dtype")?.value || "NONE",
        discountValue: Number(document.getElementById("pb-bill-dval")?.value || 0),
        servicePct: Number(document.getElementById("pb-svc-pct")?.value || 0),
        taxPct: Number(document.getElementById("pb-tax-pct")?.value || 0)
      });
      box.innerHTML = `
        <div class="flex justify-between"><span>Subtotal Item:</span><span>${formatRupiah(tot.grossItems)}</span></div>
        ${tot.totalItemDiscount > 0 ? `<div class="flex justify-between text-amber-400"><span>Diskon Per Item:</span><span>-${formatRupiah(tot.totalItemDiscount)}</span></div>` : ""}
        ${tot.billDiscountRp > 0 ? `<div class="flex justify-between text-amber-400"><span>Diskon Total Bill:</span><span>-${formatRupiah(tot.billDiscountRp)}</span></div>` : ""}
        ${tot.serviceRp > 0 ? `<div class="flex justify-between"><span>Service (${tot.servicePct}%):</span><span>${formatRupiah(tot.serviceRp)}</span></div>` : ""}
        ${tot.taxRp > 0 ? `<div class="flex justify-between"><span>Pajak/PB1 (${tot.taxPct}%):</span><span>${formatRupiah(tot.taxRp)}</span></div>` : ""}
        <div class="flex justify-between text-sm font-black text-cyan-400 border-t border-slate-700 pt-1.5 mt-1"><span>ESTIMASI TOTAL:</span><span>${formatRupiah(tot.grandTotal)}</span></div>
      `;
    },

    savePreBillDiscounts(billId, silent = false) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill) return null;
      (bill.items_json || []).forEach((it, idx) => {
        const dt = document.getElementById(`pb-item-dtype-${idx}`);
        const dv = document.getElementById(`pb-item-dval-${idx}`);
        if (dt) it.discountType = dt.value;
        if (dv) it.discountValue = Math.max(0, Number(dv.value || 0));
      });
      bill.discount_type = document.getElementById("pb-bill-dtype")?.value || bill.discount_type || "NONE";
      bill.discount_value = Math.max(0, Number(document.getElementById("pb-bill-dval")?.value ?? bill.discount_value ?? 0));
      bill.service_pct = Math.max(0, Number(document.getElementById("pb-svc-pct")?.value ?? bill.service_pct ?? 0));
      bill.tax_pct = Math.max(0, Number(document.getElementById("pb-tax-pct")?.value ?? bill.tax_pct ?? 0));
      const tot = computeBillTotals(bill);
      bill.subtotal = tot.grossItems;
      bill.discount_amount = tot.totalItemDiscount + tot.billDiscountRp;
      bill.grand_total = tot.grandTotal;
      bill.updated_at = new Date().toISOString();

      saveFnbLocalCache();
      syncFnbToCloud(bill, null);
      renderFnbTablesView();
      if (!silent && typeof showToast === "function") {
        showToast(`Diskon Pre-Bill Meja ${bill.table_number} tersimpan!`, "success");
      }
      return tot;
    },

    printPreBillReceipt(billId) {
      const tot = this.savePreBillDiscounts(billId, true);
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill || !tot) return;
      const st = getCoreAppState();
      const storeName = st?.config?.storeName || "Artur POS";
      const win = window.open("", "_blank", "width=380,height=640");
      if (!win) return;
      win.document.write(`
        <html><head><title>Pre-Bill Meja ${escapeHtml(bill.table_number)}</title>
        <style>
          body { font-family: monospace; width: 290px; margin: 0 auto; padding: 12px; font-size: 12px; color: #000; }
          .c { text-align: center; } .b { font-weight: 800; } .hr { border-top: 1px dashed #000; margin: 8px 0; }
          .row { display: flex; justify-content: space-between; margin: 3px 0; gap: 6px; }
          .sm { font-size: 10px; color: #444; }
        </style></head>
        <body onload="setTimeout(()=>{window.print();},200)">
          <div class="c b" style="font-size:15px;">${escapeHtml(storeName)}</div>
          <div class="c b">*** BILL SEMENTARA ***</div>
          <div class="c sm">Meja: ${escapeHtml(bill.table_number)} | ${new Date().toLocaleString("id-ID")}</div>
          <div class="hr"></div>
          ${tot.lineDetails
            .map(
              (d) => `
            <div class="row"><span>${escapeHtml(d.item.name)} x${d.qty}</span><span>${formatRupiah(d.gross)}</span></div>
            ${d.discountRp > 0 ? `<div class="row sm"><span>  Diskon item</span><span>-${formatRupiah(d.discountRp)}</span></div>` : ""}
            ${d.item.selectedModifiersText ? `<div class="sm">  + ${escapeHtml(d.item.selectedModifiersText)}</div>` : ""}
          `
            )
            .join("")}
          <div class="hr"></div>
          <div class="row"><span>Subtotal</span><span>${formatRupiah(tot.grossItems)}</span></div>
          ${tot.totalItemDiscount > 0 ? `<div class="row"><span>Diskon Item</span><span>-${formatRupiah(tot.totalItemDiscount)}</span></div>` : ""}
          ${tot.billDiscountRp > 0 ? `<div class="row"><span>Diskon Bill</span><span>-${formatRupiah(tot.billDiscountRp)}</span></div>` : ""}
          ${tot.serviceRp > 0 ? `<div class="row"><span>Service (${tot.servicePct}%)</span><span>${formatRupiah(tot.serviceRp)}</span></div>` : ""}
          ${tot.taxRp > 0 ? `<div class="row"><span>PB1/PPN (${tot.taxPct}%)</span><span>${formatRupiah(tot.taxRp)}</span></div>` : ""}
          <div class="hr"></div>
          <div class="row b" style="font-size:14px;"><span>TOTAL</span><span>${formatRupiah(tot.grandTotal)}</span></div>
          <div class="hr"></div>
          <div class="c sm">BUKAN BUKTI PEMBAYARAN<br/>Silakan bayar di kasir</div>
        </body></html>
      `);
      win.document.close();
    },

    printKitchenChecker(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill) return;
      const win = window.open("", "_blank", "width=360,height=560");
      if (!win) return;
      win.document.write(`
        <html><head><title>Checker Meja ${escapeHtml(bill.table_number)}</title>
        <style>
          body { font-family: monospace; width: 280px; margin: 0 auto; padding: 12px; font-size: 13px; color: #000; }
          .c { text-align: center; } .b { font-weight: 800; } .hr { border-top: 2px dashed #000; margin: 8px 0; }
          .it { margin: 6px 0; } .mod { font-size: 11px; padding-left: 12px; }
        </style></head>
        <body onload="setTimeout(()=>{window.print();},200)">
          <div class="c b" style="font-size:16px;">CHECKER DAPUR</div>
          <div class="c b">MEJA ${escapeHtml(bill.table_number)}</div>
          <div class="c" style="font-size:11px;">${new Date().toLocaleString("id-ID")}</div>
          <div class="hr"></div>
          ${(bill.items_json || [])
            .map(
              (it) => `
            <div class="it">
              <div class="b">[ ] ${Number(it.qty || 1)}x ${escapeHtml(it.name)}</div>
              ${it.selectedModifiersText ? `<div class="mod">→ ${escapeHtml(it.selectedModifiersText)}</div>` : ""}
              ${it.note ? `<div class="mod">Catatan: ${escapeHtml(it.note)}</div>` : ""}
            </div>
          `
            )
            .join("")}
          <div class="hr"></div>
          <div class="c" style="font-size:10px;">Cek kembali sebelum disajikan</div>
        </body></html>
      `);
      win.document.close();
    },

    // ==================== 3. RESERVASI MEJA (STATUS BOOKED) ====================
    openReservationModal(tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">📅 Reservasi Meja ${escapeHtml(tbl.table_number)}</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nama Tamu</label>
              <input id="resv-name" type="text" placeholder="Contoh: Bpk. Budi" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="font-bold block mb-1">No. WhatsApp</label>
                <input id="resv-phone" type="text" placeholder="0812..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="font-bold block mb-1">Jumlah Tamu</label>
                <input id="resv-pax" type="number" min="1" value="${Number(tbl.capacity || 4)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div>
              <label class="font-bold block mb-1">Jam Kedatangan</label>
              <input id="resv-time" type="time" value="19:00" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="font-bold block mb-1">Catatan (Opsional)</label>
              <input id="resv-note" type="text" placeholder="Contoh: Ultah / Kursi bayi" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveTableReservation('${escapeHtml(tbl.id)}')" class="px-4 py-2 rounded-xl bg-indigo-600 text-white font-black cursor-pointer">Simpan Booking</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveTableReservation(tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      const guestName = document.getElementById("resv-name")?.value.trim();
      if (!tbl || !guestName) {
        if (typeof showToast === "function") showToast("Nama tamu wajib diisi!", "warning");
        return;
      }
      tbl.status = "BOOKED";
      tbl.reservation_json = {
        guestName,
        phone: document.getElementById("resv-phone")?.value.trim() || "",
        pax: Math.max(1, Number(document.getElementById("resv-pax")?.value || 2)),
        time: document.getElementById("resv-time")?.value || "",
        note: document.getElementById("resv-note")?.value.trim() || "",
        createdAt: new Date().toISOString()
      };
      tbl.updated_at = new Date().toISOString();
      saveFnbLocalCache();
      syncTablesToCloud([tbl]);
      if (typeof closeModal === "function") closeModal();
      renderFnbTablesView();
      if (typeof showToast === "function") showToast(`Meja ${tbl.table_number} dibooking untuk ${guestName}!`, "success");
    },

    checkInReservation(tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      const guestName = tbl.reservation_json?.guestName || `Meja ${tbl.table_number}`;
      tbl.reservation_json = null;
      this.openNewBillForTable(tableId);
      const bill = fnbState.openBills.find((b) => b.id === fnbState.activeBillIdForPos);
      if (bill) {
        bill.customer_name = guestName;
        saveFnbLocalCache();
        syncFnbToCloud(bill, null);
      }
    },

    cancelReservation(tableId) {
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (!tbl) return;
      tbl.status = "KOSONG";
      tbl.reservation_json = null;
      tbl.updated_at = new Date().toISOString();
      saveFnbLocalCache();
      syncTablesToCloud([tbl]);
      renderFnbTablesView();
      if (typeof showToast === "function") showToast(`Reservasi Meja ${tbl.table_number} dibatalkan.`, "info");
    },

    // ==================== 4. SHIFT KASIR (CASH DRAWER) ====================
    openCashShiftModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">🟢 Buka Shift Kasir Baru</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nama Kasir Bertugas</label>
              <input id="shift-cashier-name" type="text" placeholder="Contoh: Rina" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div>
              <label class="font-bold block mb-1">Modal Awal Laci (Rp)</label>
              <input id="shift-opening-cash" type="number" min="0" value="200000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.confirmOpenCashShift()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-black cursor-pointer">Mulai Shift</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    confirmOpenCashShift() {
      const cashierName = document.getElementById("shift-cashier-name")?.value.trim();
      const openingCash = Math.max(0, Number(document.getElementById("shift-opening-cash")?.value || 0));
      if (!cashierName) {
        if (typeof showToast === "function") showToast("Nama kasir wajib diisi!", "warning");
        return;
      }
      const st = getCoreAppState();
      if (!st) return;
      if (!Array.isArray(st.cashShifts)) st.cashShifts = [];
      const newShift = {
        id: "SHF-" + Date.now(),
        cashierName,
        openingCash,
        expectedCash: openingCash,
        actualCash: null,
        variance: 0,
        status: "OPEN",
        movements: [],
        notes: "",
        openedAt: new Date().toISOString(),
        closedAt: null
      };
      st.cashShifts.unshift(newShift);
      persistCoreStateToCloud();
      syncCashShiftToCloud(newShift);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderCashShiftView();
      if (typeof showToast === "function") showToast(`Shift dibuka untuk ${cashierName} (Modal ${formatRupiah(openingCash)}).`, "success");
    },

    openCashMovementModal(type) {
      const isOut = type === "KAS_KELUAR";
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">${isOut ? "➖ Kas Keluar Operasional" : "➕ Kas Masuk Laci"}</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nominal (Rp)</label>
              <input id="mv-amount" type="number" min="1" placeholder="Contoh: 25000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div>
              <label class="font-bold block mb-1">Keterangan</label>
              <input id="mv-note" type="text" placeholder="${isOut ? "Contoh: Beli es batu / galon" : "Contoh: Tambahan uang receh"}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveCashMovement('${escapeHtml(type)}')" class="px-4 py-2 rounded-xl ${isOut ? "bg-amber-500 text-navy-950" : "bg-emerald-600 text-white"} font-black cursor-pointer">Simpan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveCashMovement(type) {
      const shift = getActiveCashShift();
      const amount = Number(document.getElementById("mv-amount")?.value || 0);
      const note = document.getElementById("mv-note")?.value.trim() || type;
      if (!shift || amount <= 0) {
        if (typeof showToast === "function") showToast("Nominal harus lebih dari 0!", "warning");
        return;
      }
      if (!Array.isArray(shift.movements)) shift.movements = [];
      shift.movements.unshift({ id: "MV-" + Date.now(), type, amount, note, date: new Date().toISOString() });

      const st = getCoreAppState();
      if (type === "KAS_KELUAR" && st && Array.isArray(st.journals)) {
        const refId = `JRN-PETTY-${Date.now()}`;
        st.journals.unshift({
          id: refId,
          ref: refId,
          date: new Date().toISOString(),
          description: `Kas Keluar Shift (${shift.cashierName}): ${note}`,
          entries: [
            { accountCode: "5209", accountName: "Beban Operasional Kas Kecil / Shift", debit: amount, credit: 0 },
            { accountCode: "1101", accountName: "Kas Kasir / Laci Tunai", debit: 0, credit: amount }
          ]
        });
      }

      shift.expectedCash = computeShiftStats(shift).expectedCash;
      persistCoreStateToCloud();
      syncCashShiftToCloud(shift);
      if (typeof closeModal === "function") closeModal();
      renderCashShiftView();
      if (typeof showToast === "function") showToast(`${type === "KAS_MASUK" ? "Kas masuk" : "Kas keluar"} ${formatRupiah(amount)} tercatat.`, "success");
    },

    openCloseCashShiftModal() {
      const shift = getActiveCashShift();
      if (!shift || typeof openModal !== "function") return;
      const stats = computeShiftStats(shift);
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black text-rose-500">🔴 Tutup Shift &amp; Rekonsiliasi Kas</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 space-y-1">
            <div class="flex justify-between"><span>Saldo Tunai Seharusnya:</span><b class="font-mono text-cyan-500">${formatRupiah(stats.expectedCash)}</b></div>
            <div class="flex justify-between"><span>Total Non-Tunai (QRIS/EDC):</span><b class="font-mono">${formatRupiah(stats.nonCashSales)}</b></div>
          </div>
          <div class="space-y-2.5">
            <div>
              <label class="font-bold block mb-1">Uang Tunai Fisik di Laci (Rp)</label>
              <input id="close-actual-cash" type="number" min="0" value="${stats.expectedCash}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm font-black" />
            </div>
            <div>
              <label class="font-bold block mb-1">Catatan Tutup Shift</label>
              <input id="close-shift-note" type="text" placeholder="Opsional..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.confirmCloseCashShift()" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-black cursor-pointer">Tutup Shift Sekarang</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    confirmCloseCashShift() {
      const shift = getActiveCashShift();
      if (!shift) return;
      const stats = computeShiftStats(shift);
      const actualCash = Math.max(0, Number(document.getElementById("close-actual-cash")?.value || 0));
      const variance = actualCash - stats.expectedCash;
      shift.expectedCash = stats.expectedCash;
      shift.actualCash = actualCash;
      shift.variance = variance;
      shift.notes = document.getElementById("close-shift-note")?.value.trim() || "";
      shift.status = "CLOSED";
      shift.closedAt = new Date().toISOString();

      const st = getCoreAppState();
      if (variance !== 0 && st && Array.isArray(st.journals)) {
        const refId = `JRN-VAR-${Date.now()}`;
        const absVar = Math.abs(variance);
        st.journals.unshift({
          id: refId,
          ref: refId,
          date: shift.closedAt,
          description: `Selisih Kas Tutup Shift (${shift.cashierName}): ${variance > 0 ? "+" : "-"}${formatRupiah(absVar)}`,
          entries:
            variance < 0
              ? [
                  { accountCode: "7101", accountName: "Pendapatan / Beban Selisih Kas", debit: absVar, credit: 0 },
                  { accountCode: "1101", accountName: "Kas Kasir / Laci Tunai", debit: 0, credit: absVar }
                ]
              : [
                  { accountCode: "1101", accountName: "Kas Kasir / Laci Tunai", debit: absVar, credit: 0 },
                  { accountCode: "7101", accountName: "Pendapatan / Beban Selisih Kas", debit: 0, credit: absVar }
                ]
        });
      }

      persistCoreStateToCloud();
      syncCashShiftToCloud(shift);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderCashShiftView();
      if (typeof showToast === "function") showToast(`Shift ${shift.cashierName} ditutup! Selisih: ${formatRupiah(variance)}`, "success");
    },

    printShiftReport(shiftId) {
      const st = getCoreAppState();
      const s = (st?.cashShifts || []).find((x) => x.id === shiftId);
      if (!s) return;
      const stats = computeShiftStats(s);
      const storeName = st?.config?.storeName || "Artur POS";
      const win = window.open("", "_blank", "width=380,height=640");
      if (!win) return;
      win.document.write(`
        <html><head><title>Z-Report Shift ${escapeHtml(s.cashierName)}</title>
        <style>body{font-family:monospace;width:290px;margin:0 auto;padding:12px;font-size:12px;}.c{text-align:center;}.b{font-weight:800;}.hr{border-top:1px dashed #000;margin:8px 0;}.row{display:flex;justify-content:space-between;margin:3px 0;}</style></head>
        <body onload="setTimeout(()=>{window.print();},200)">
          <div class="c b" style="font-size:15px;">${escapeHtml(storeName)}</div>
          <div class="c b">LAPORAN SHIFT (Z-REPORT)</div>
          <div class="hr"></div>
          <div class="row"><span>Kasir</span><span>${escapeHtml(s.cashierName)}</span></div>
          <div class="row"><span>Status</span><span>${escapeHtml(s.status)}</span></div>
          <div class="row"><span>Mulai</span><span>${new Date(s.openedAt).toLocaleString("id-ID")}</span></div>
          ${s.closedAt ? `<div class="row"><span>Tutup</span><span>${new Date(s.closedAt).toLocaleString("id-ID")}</span></div>` : ""}
          <div class="hr"></div>
          <div class="row"><span>Modal Awal</span><span>${formatRupiah(s.openingCash)}</span></div>
          <div class="row"><span>Penjualan Tunai</span><span>${formatRupiah(stats.cashSales)}</span></div>
          <div class="row"><span>Kas Masuk (+)</span><span>${formatRupiah(stats.cashIn)}</span></div>
          <div class="row"><span>Kas Keluar (-)</span><span>${formatRupiah(stats.cashOut)}</span></div>
          <div class="hr"></div>
          <div class="row b"><span>Expected Laci</span><span>${formatRupiah(stats.expectedCash)}</span></div>
          ${s.status === "CLOSED" ? `<div class="row b"><span>Kas Fisik</span><span>${formatRupiah(s.actualCash)}</span></div><div class="row b"><span>Selisih</span><span>${formatRupiah(s.variance)}</span></div>` : ""}
          <div class="row"><span>Non-Tunai</span><span>${formatRupiah(stats.nonCashSales)}</span></div>
          <div class="hr"></div>
          <div class="c" style="font-size:10px;">ARTUR POS v${ARTUR_FNB_VERSION}</div>
        </body></html>
      `);
      win.document.close();
    },

    // ==================== 5. BAHAN BAKU (BOM) & LOW STOCK ====================
    showLowStockAlertsModal() {
      const lows = getLowStockMaterials();
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black text-rose-500">⚠️ Daftar Bahan Baku Menipis (${lows.length})</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          ${
            lows.length === 0
              ? `<div class="p-6 text-center text-emerald-500 font-bold">Semua stok bahan baku dalam kondisi aman!</div>`
              : `<div class="space-y-2 max-h-64 overflow-y-auto">
                  ${lows
                    .map(
                      (m) => `
                    <div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between">
                      <div>
                        <div class="font-black">${escapeHtml(m.name)}</div>
                        <div class="text-[11px] text-slate-400">Batas minimum: ${m.minStock} ${escapeHtml(m.unit || "")}</div>
                      </div>
                      <div class="font-mono font-black text-rose-500">${m.stock} ${escapeHtml(m.unit || "")}</div>
                    </div>
                  `
                    )
                    .join("")}
                </div>`
          }
          <div class="flex justify-end">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Tutup</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    openAddRawMaterialModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">+ Tambah Bahan Baku (BOM)</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">Nama Bahan Baku</label>
              <input id="rm-name" type="text" placeholder="Contoh: Biji Kopi Arabica" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="font-bold block mb-1">Satuan</label>
                <input id="rm-unit" type="text" value="gram" placeholder="gram / ml / pcs" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              </div>
              <div>
                <label class="font-bold block mb-1">HPP per Satuan (Rp)</label>
                <input id="rm-cost" type="number" value="0" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="font-bold block mb-1">Stok Awal</label>
                <input id="rm-stock" type="number" step="0.01" value="1000" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="font-bold block mb-1">Batas Stok Menipis</label>
                <input id="rm-min" type="number" step="0.01" value="200" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveRawMaterial()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-black cursor-pointer">Simpan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveRawMaterial() {
      const name = document.getElementById("rm-name")?.value.trim();
      if (!name) return;
      const st = getCoreAppState();
      if (!st) return;
      if (!Array.isArray(st.rawMaterials)) st.rawMaterials = [];
      const mat = {
        id: "MAT-" + Date.now(),
        name,
        unit: document.getElementById("rm-unit")?.value.trim() || "gram",
        costPerUnit: Math.max(0, Number(document.getElementById("rm-cost")?.value || 0)),
        stock: Math.max(0, Number(document.getElementById("rm-stock")?.value || 0)),
        minStock: Math.max(0, Number(document.getElementById("rm-min")?.value || 0))
      };
      st.rawMaterials.unshift(mat);
      persistCoreStateToCloud();
      syncRawMaterialsToCloud([mat]);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderQuickStockOpnameView();
      if (typeof showToast === "function") showToast(`Bahan baku "${name}" ditambahkan!`, "success");
    },

    openEditRawMaterialModal(id) {
      const st = getCoreAppState();
      const m = (st?.rawMaterials || []).find((x) => String(x.id) === String(id));
      if (!m || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black">✏️ Edit Bahan Baku</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <div class="space-y-3">
            <input id="edit-rm-name" type="text" value="${escapeHtml(m.name)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
            <div class="grid grid-cols-2 gap-2.5">
              <input id="edit-rm-unit" type="text" value="${escapeHtml(m.unit || "gram")}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
              <input id="edit-rm-cost" type="number" value="${Number(m.costPerUnit || 0)}" placeholder="HPP" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="text-[10px] font-bold">Stok Saat Ini</label>
                <input id="edit-rm-stock" type="number" step="0.01" value="${Number(m.stock || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
              <div>
                <label class="text-[10px] font-bold">Batas Min.</label>
                <input id="edit-rm-min" type="number" step="0.01" value="${Number(m.minStock || 0)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
              </div>
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.saveEditedRawMaterial('${escapeHtml(m.id)}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-black cursor-pointer">Simpan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveEditedRawMaterial(id) {
      const st = getCoreAppState();
      const m = (st?.rawMaterials || []).find((x) => String(x.id) === String(id));
      if (!m) return;
      m.name = document.getElementById("edit-rm-name")?.value.trim() || m.name;
      m.unit = document.getElementById("edit-rm-unit")?.value.trim() || m.unit;
      m.costPerUnit = Math.max(0, Number(document.getElementById("edit-rm-cost")?.value || 0));
      m.stock = Math.max(0, Number(document.getElementById("edit-rm-stock")?.value || 0));
      m.minStock = Math.max(0, Number(document.getElementById("edit-rm-min")?.value || 0));
      persistCoreStateToCloud();
      syncRawMaterialsToCloud([m]);
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderQuickStockOpnameView();
      if (typeof showToast === "function") showToast(`Bahan baku "${m.name}" diperbarui!`, "success");
    },

    confirmDeleteRawMaterial(id) {
      const st = getCoreAppState();
      const m = (st?.rawMaterials || []).find((x) => String(x.id) === String(id));
      if (!m || typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 class="text-base font-black text-rose-500">🗑️ Hapus Bahan Baku?</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">✕</button>
          </div>
          <p>Yakin ingin menghapus bahan baku <b>${escapeHtml(m.name)}</b>?</p>
          <div class="flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer">Batal</button>
            <button type="button" onclick="window.fnbActions.deleteRawMaterial('${escapeHtml(m.id)}')" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">Ya, Hapus</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    deleteRawMaterial(id) {
      const st = getCoreAppState();
      if (!st || !Array.isArray(st.rawMaterials)) return;
      st.rawMaterials = st.rawMaterials.filter((x) => String(x.id) !== String(id));
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderQuickStockOpnameView();
    },

    // ==================== 6. ANALITIK & EXPORT CSV WASTE ====================
    setAnalyticsPeriod(period) {
      fnbState.activeAnalyticsPeriod = period || "MONTH";
      renderAnalyticsAndWasteView();
    },

    exportWasteReportCsv() {
      const { wasteLogs } = getAnalyticsFilteredData(fnbState.activeAnalyticsPeriod || "MONTH");
      const csvCell = (val) => {
        const s = String(val ?? "");
        const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const rows = [
        ["Tanggal", "Item", "Divisi", "Meja", "Qty", "HPP/Unit", "Total Kerugian", "Alasan"].map(csvCell).join(","),
        ...wasteLogs.map((w) =>
          [w.date, w.itemName, w.division, w.tableNumber, w.qty, w.unitCost, w.totalCost, w.reason].map(csvCell).join(",")
        )
      ];
      const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `laporan-waste-${fnbState.activeAnalyticsPeriod}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (typeof showToast === "function") showToast("Laporan CSV Food Waste berhasil diunduh!", "success");
    }
  };

  // ==========================================================================
  // 13. HOOK CHECKOUT KASIR, DOM WATCHER & BOOTSTRAP
  // ==========================================================================
  function hookCorePosFunctions() {
    hookCoreLogoutFunctions();

    if (!document._fnbSidebarGuardAttached) {
      document.addEventListener(
        "click",
        (ev) => {
          const navBtn = ev.target.closest("#sidebar-nav button, #sidebar-nav a");
          if (!navBtn) return;
          const btnId = navBtn.id || "";
          const isCustomAddonBtn = CUSTOM_TAB_IDS.some((id) => btnId === `nav-btn-${id}`);

          if (!isCustomAddonBtn) {
            fnbState.isAddonViewActive = false;
            window.currentTab = "pos";
            try {
              if (typeof currentTab !== "undefined") currentTab = "pos";
            } catch (e) {}
            CUSTOM_TAB_IDS.forEach((id) => {
              document
                .getElementById(`nav-btn-${id}`)
                ?.classList.remove("bg-cyanbrand-500", "text-navy-950", "font-black");
            });
          }
        },
        true
      );
      document._fnbSidebarGuardAttached = true;
    }

    if (typeof window.switchModule === "function" && !window.switchModule._fnbTabSyncHooked) {
      const origSwitchModule = window.switchModule;
      window.switchModule = function (moduleName) {
        if (moduleName && !CUSTOM_TAB_IDS.includes(moduleName)) {
          fnbState.isAddonViewActive = false;
          window.currentTab = moduleName;
          try {
            if (typeof currentTab !== "undefined") currentTab = moduleName;
          } catch (e) {}
          CUSTOM_TAB_IDS.forEach((id) => {
            document
              .getElementById(`nav-btn-${id}`)
              ?.classList.remove("bg-cyanbrand-500", "text-navy-950", "font-black");
          });
        }
        return origSwitchModule.apply(this, arguments);
      };
      window.switchModule._fnbTabSyncHooked = true;
    }

    if (typeof window.completeCheckout === "function" && !window.completeCheckout._fnbHooked) {
      const origCheckout = window.completeCheckout;
      window.completeCheckout = function () {
        const st = getCoreAppState();
        const prevTxCount = (st?.transactions || []).length;
        const paidBillId = fnbState.activeBillIdForPos;
        const hasSplitCtx = Boolean(fnbState.splitPartialContext);
        let handled = false;

        const handlePostCheckout = () => {
          if (handled) return true;
          const updatedSt = getCoreAppState();
          const newTx = (updatedSt?.transactions || [])[0];
          if (!newTx || (updatedSt?.transactions || []).length <= prevTxCount) return false;
          handled = true;

          const loyaltyResult = processMemberLoyaltyOnCheckout(newTx);
          postFnbAccountingJournal(newTx);

          // Auto-deduct BOM hanya untuk item yang belum pernah dipotong sebelumnya
          const itemsNeedingBom = hasSplitCtx
            ? []
            : (newTx.items || []).filter((it) => !it.bomDeducted);
          if (itemsNeedingBom.length > 0) {
            deductBomIngredientsForItems(itemsNeedingBom, `Kasir ${newTx.invoice || ""}`);
          }

          if (Date.now() - fnbState.lastCatalogSyncAt > 5000) {
            syncProductsCatalogToCloud();
          }

          const currentMode = getActiveBusinessMode();
          if (!paidBillId && !hasSplitCtx && (currentMode === "HYBRID" || currentMode === "FNB")) {
            const fnbOnlyItems = (newTx.items || []).filter((it) => resolveProductDivision(it) === "FNB");
            if (fnbOnlyItems.length > 0) {
              const now = new Date().toISOString();
              const tenantId = getFnbTenantId();
              const counterTickets = createMultiStationKdsTickets({
                tenantId,
                billId: newTx.id,
                tableNumber: newTx.invoice || "COUNTER",
                orderType: currentMode === "HYBRID" ? "HYBRID_COUNTER" : "TAKE_AWAY",
                items: fnbOnlyItems,
                notes: `Antrean Kasir: ${newTx.customerName || "Tamu"}`,
                now
              });
              if (counterTickets.length > 0) {
                counterTickets.forEach((tkt) => fnbState.kdsOrders.unshift(tkt));
                saveFnbLocalCache();
                const sb = getSupaClient();
                if (sb) safePromise(sb.from("artur_kds_orders").upsert(counterTickets, { onConflict: "id" }));
                playFnbNotificationBell("ORDER");
                if (typeof showToast === "function") {
                  showToast(`${fnbOnlyItems.length} item F&B otomatis dikirim ke KDS Barista/Dapur!`, "info");
                }
              }
            }
          }

          if (hasSplitCtx) {
            finalizePartialSplitBillPayment();
          } else if (paidBillId) {
            finalizePaidOpenBill(paidBillId);
          }

          showWhatsAppReceiptQuickModal(
            newTx,
            loyaltyResult.memberObj,
            loyaltyResult.earnedPts,
            loyaltyResult.usedPts
          );
          return true;
        };

        const res = origCheckout.apply(this, arguments);

        Promise.resolve(res).finally(() => {
          if (handlePostCheckout()) return;
          let tries = 0;
          const retryTimer = setInterval(() => {
            tries += 1;
            if (handlePostCheckout() || tries >= 15) {
              clearInterval(retryTimer);
            }
          }, 200);
        });

        return res;
      };
      window.completeCheckout._fnbHooked = true;
    }
  }

  function startPersistentDomWatcher() {
    const observer = new MutationObserver(() => {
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
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  function startFnbBackgroundPolling() {
    if (fnbState.pollingInterval) clearInterval(fnbState.pollingInterval);
    fnbState.pollingInterval = setInterval(() => {
      fnbState.pollTickCount += 1;
      hookCorePosFunctions();
      captureActiveUserSessionSafely(false);
      checkFnbTenantChangeAndResync();
      pullFnbFromCloud();
      updateSidebarBadges();
      if (fnbState.pollTickCount % 15 === 0) {
        syncProductsCatalogToCloud();
      }
    }, 4000);
  }

  function initArturFnbModule() {
    if (fnbState.initialized) return;
    fnbState.initialized = true;

    // Jika URL berisi ?qr_table=..., langsung tampilkan antarmuka Self-Order HP Tamu
    if (new URLSearchParams(window.location.search).get("qr_table")) {
      launchCustomerQrOrderScreen();
      return;
    }

    try {
      console.info(`[ARTUR POS F&B Addons] Loaded v${ARTUR_FNB_VERSION} (${ARTUR_FNB_BUILD_DATE})`);
    } catch (e) {}
    ensureDynamicWebManifest();
    setupPwaInstallListener();
    restoreSessionOnRefreshIfValid();
    initAutoLogoutWatcher();
    loadFnbLocalCache();
    ensureFnbAccountingCoa();
    ensureCrmLoyaltyStore();
    syncHybridModeWithLicense();
    verifyPosAccessFromCloud(fnbState.activeTenantId);
    setupAudioAutoUnlock();
    injectSidebarNavigation();
    injectHybridModeHeaderControl();
    injectHeaderUtilityControls();
    hookCorePosFunctions();
    startPersistentDomWatcher();
    setupFnbSupabaseRealtime();

    pullFnbFromCloud().then(() => {
      seedDefaultTablesIfEmpty();
      updateSidebarBadges();
      syncProductsCatalogToCloud();
      checkLicenseExpiryPopup(false);
    });

    startKdsLiveTimer();
    startFnbBackgroundPolling();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => setTimeout(initArturFnbModule, 250));
  } else {
    setTimeout(initArturFnbModule, 250);
  }
})();
