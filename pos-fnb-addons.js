/* ============================================================================
- ARTUR POS — F&B, KDS, QR SELF-ORDER, CRM LOYALTY, VOUCHER, OPNAME, ABSENSI
- File: pos-fnb-addons.js (Lengkap Utuh — Tinggal Timpa / Replace)
- Termasuk:
  1. Fix Race Condition Status Denah Meja (KOSONG <-> TERISI <-> MENUNGGU_BILL)
  2. Split Bill (Bayar sebagian item & qty di Kasir)
  3. Move Table (Pindah meja + update Open Bill & KDS)
  4. Join Table (Gabung 2 meja / open bill menjadi 1 bill)
  5. Editor Modifier Menu (Topping / Level / Extra +harga)
  6. Kelola / Void Item Open Bill (Opsi batal vs sudah dimasak -> Jurnal Waste)
  7. Jurnal Akuntansi Hybrid (Ritel vs F&B, Stock Opname, Void/Waste)
- ============================================================================ */

(function () {
  "use strict";

  const FNB_CACHE_PREFIX = "ARTUR_FNB_CACHE_V2_";
  const DEFAULT_SUPA_URL = "https://hzhvldpfzivjkkffzayl.supabase.co";
  const DEFAULT_SUPA_KEY =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh6aHZsZHBmeml2amtrZmZ6YXlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYzNzM0ODIsImV4cCI6MjA5MTk0OTQ4Mn0.3R0s6s91X7V-9k-3N7lW0p_f2j5k_p9q3m6z8x2w4v0";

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
    verifiedLicenseMeta: null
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
      const st = getCoreAppState();
      const url = (st?.config?.supabaseUrl || DEFAULT_SUPA_URL).trim();
      const key = (st?.config?.supabaseKey || DEFAULT_SUPA_KEY).trim();
      if (url && key) {
        window.supabaseClient = window.supabase.createClient(url, key);
        return window.supabaseClient;
      }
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
      if (tab === "fnb_tables") {
        renderFnbTablesView();
        return;
      }
      if (tab === "fnb_kds") {
        renderFnbKdsView();
        return;
      }
      if (tab === "crm_members") {
        renderCrmMembersView();
        return;
      }
      if (tab === "fnb_vouchers") {
        renderVouchersAndBundlesView();
        return;
      }
      if (tab === "fnb_stock_opname") {
        renderQuickStockOpnameView();
        return;
      }
      if (tab === "fnb_attendance") {
        renderStaffAttendanceView();
        return;
      }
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
    fnbState.selectedTableId = null;
    fnbState.verifiedLicenseMeta = null;
    fnbState.alertedCallTableIds.clear();
    fnbState.alertedQrOrderIds.clear();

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

  function resolveProductDivision(productOrItem) {
    if (!productOrItem) return "RETAIL";
    const st = getCoreAppState();
    const prod = (st?.products || []).find(
      (p) => String(p.id) === String(productOrItem.productId || productOrItem.id)
    );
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
      { code: "5205", name: "Beban Food Waste, Spoilage & Void Dapur", type: "EXPENSE", normalBalance: "DEBIT" }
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
    const discountAmount = Number(tx.discount || tx.discountAmount || 0);
    const netSales = Math.max(0, grandTotal - taxAmount - serviceAmount);

    let retailGrossSales = 0;
    let fnbGrossSales = 0;
    let retailCogs = 0;
    let fnbCogs = 0;

    (tx.items || []).forEach((it) => {
      // Abaikan baris potongan poin/voucher (harga negatif) dalam proporsi gross item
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
        txId: tx.id,
        date: tx.date || new Date().toISOString(),
        description: `Penjualan ${tx.invoice || tx.id} (${tx.customerName || "Tamu"}) - ${modeTag}`,
        entries: entries
      });
      persistCoreStateToCloud();
    }
  }

  function postStockOpnameAdjustmentJournal({ product, diffQty, division }) {
    const st = getCoreAppState();
    if (!st || !Array.isArray(st.journals) || !diffQty || diffQty === 0) return;

    const unitCost = Number(product.cost || 0);
    const amount = Math.abs(diffQty) * unitCost;
    if (amount <= 0) return;

    const isFnb = String(division || resolveProductDivision(product)).toUpperCase() === "FNB";
    const invCode = isFnb ? "1302" : "1301";
    const invName = isFnb ? "Persediaan Bahan Baku & Kemasan (F&B)" : "Persediaan Barang Dagang (Ritel)";
    const expCode = isFnb ? "5205" : "5101";
    const expName = isFnb ? "Beban Food Waste, Spoilage & Void Dapur" : "Harga Pokok Penjualan (HPP) - Ritel";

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

    const refId = `JRN-OPN-${Date.now()}`;
    st.journals.unshift({
      id: refId,
      ref: refId,
      date: new Date().toISOString(),
      description: `Penyesuaian Stock Opname: ${product.name} (${diffQty > 0 ? "+" : ""}${diffQty})`,
      entries
    });
    persistCoreStateToCloud();
  }

  function postVoidWasteJournal({ item, tableNumber }) {
    const st = getCoreAppState();
    if (!st || !Array.isArray(st.journals) || !item) return;
    const prod = (st.products || []).find((p) => String(p.id) === String(item.productId || item.id));
    const unitCost = Number(item.cost || prod?.cost || 0);
    const qty = Math.max(1, Number(item.qty || 1));
    const amount = unitCost * qty;
    if (amount <= 0) return;

    const isFnb = resolveProductDivision(item) === "FNB";
    const invCode = isFnb ? "1302" : "1301";
    const invName = isFnb ? "Persediaan Bahan Baku & Kemasan (F&B)" : "Persediaan Barang Dagang (Ritel)";
    const refId = `JRN-WST-${Date.now()}`;

    st.journals.unshift({
      id: refId,
      ref: refId,
      date: new Date().toISOString(),
      description: `Void / Food Waste Dapur: ${item.name} x${qty} (Meja ${tableNumber || "-"})`,
      entries: [
        { accountCode: "5205", accountName: "Beban Food Waste, Spoilage & Void Dapur", debit: amount, credit: 0 },
        { accountCode: invCode, accountName: invName, debit: 0, credit: amount }
      ]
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
        tblRes.data.forEach((cloudTbl) => {
          const normalizedTbl = { ...cloudTbl, tenant_id: rawTenant };
          const localMatch = fnbState.tables.find(
            (t) =>
              t.id === cloudTbl.id ||
              String(t.table_number || "").trim().toUpperCase() ===
                String(cloudTbl.table_number || "").trim().toUpperCase()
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
          // Anti race-condition: abaikan bill yang baru saja dibayar / di-merge dalam 15 detik terakhir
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
          if (matchedTbl && matchedTbl.status === "KOSONG") {
            matchedTbl.status = "TERISI";
            matchedTbl.active_bill_id = normalizedBill.id;
          }
        });

        const recentLocalOnly = fnbState.openBills.filter((b) => {
          if (b.status !== "OPEN" || cloudOpenMap.has(b.id)) return false;
          const ageMs = nowMs - new Date(b.updated_at || b.opened_at || 0).getTime();
          return ageMs < 10000;
        });

        fnbState.openBills = [...Array.from(cloudOpenMap.values()), ...recentLocalOnly];

        const activeBillIds = new Set(fnbState.openBills.filter((b) => b.status === "OPEN").map((b) => b.id));
        fnbState.tables.forEach((t) => {
          if (t.status !== "KOSONG" && t.active_bill_id && !activeBillIds.has(t.active_bill_id)) {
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
    if (!st.loyaltyConfig) {
      st.loyaltyConfig = {
        earnRupiahPerPoint: 10000,
        redeemPointValueRupiah: 500,
        minRedeemPoints: 10
      };
    }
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
  // 6. KDS MULTI-STATION TICKET BUILDER & OPEN BILL LOGIC (FIXED MEJA KOSONG)
  // ==========================================================================
  function createMultiStationKdsTickets({ tenantId, billId, tableNumber, orderType, items, notes, now }) {
    const st = getCoreAppState();
    const products = st?.products || [];
    const currentMode = getActiveBusinessMode();
    const groupedByStation = {};

    (items || []).forEach((it) => {
      if (currentMode === "HYBRID" && resolveProductDivision(it) === "RETAIL") {
        return;
      }
      const prod = products.find((p) => p.id === (it.productId || it.id));
      const station = (it.station || prod?.kdsStation || "KITCHEN").toUpperCase();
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
    if (bill) {
      bill.status = "PAID";
      bill.has_unread_qr_order = false;
      bill.updated_at = now;
    }

    // Pastikan meja langsung KOSONG baik dicocokkan lewat active_bill_id maupun table_number
    fnbState.tables.forEach((t) => {
      const matchById = t.active_bill_id && t.active_bill_id === billId;
      const matchByNum = targetTableNum && String(t.table_number || "").trim().toUpperCase() === targetTableNum;
      if (matchById || matchByNum) {
        t.status = "KOSONG";
        t.active_bill_id = null;
        t.merged_into_table_id = null;
        t.updated_at = now;
      }
    });

    // Tutup juga semua bill OPEN lain yang masih nyangkut di nomor meja yang sama (khusus QR self-order ganda)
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
        if (targetTableNum) {
          await sb
            .from("artur_open_bills")
            .update({ status: "PAID", has_unread_qr_order: false, updated_at: now })
            .eq("tenant_id", cleanTenant)
            .eq("table_number", bill.table_number)
            .eq("status", "OPEN");
        } else if (bill) {
          await sb.from("artur_open_bills").upsert({ ...bill, tenant_id: cleanTenant }, { onConflict: "id" });
        }
        if (fnbState.tables.length > 0) {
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
        bill.grand_total = bill.subtotal;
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
      { id: "fnb_attendance", icon: "📸", label: "Absensi Selfie Kasir", badgeId: "badge-fnb-attendance" }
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
  }

  function updateSidebarBadges() {
    const st = getCoreAppState();
    const activeBills = fnbState.openBills.filter((b) => b.status === "OPEN").length;
    const activeKds = fnbState.kdsOrders.filter((k) => k.status !== "SELESAI").length;
    const membersCount = (st?.members || []).length;
    const voucherCount = (st?.vouchers || []).filter((v) => !v.used).length + (st?.comboBundles || []).length;
    const opnameCount = (st?.stockOpnameLogs || []).length;
    const attCount = (st?.attendanceLogs || []).length;

    const setB = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };
    setB("badge-fnb-tables", activeBills);
    setB("badge-fnb-kds", activeKds);
    setB("badge-crm-members", membersCount);
    setB("badge-fnb-vouchers", voucherCount);
    setB("badge-fnb-opname", opnameCount);
    setB("badge-fnb-attendance", attCount);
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
      memberObj ? `Member: ${memberObj.name} (+${earnedPts} Poin | Saldo: ${memberObj.points} Poin)` : ""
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
          <button type="button" onclick="closeModal()" class="px-4 py-2.5 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold">Selesai</button>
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
              const isOccupied = Boolean(bill) || tbl.status !== "KOSONG";
              const cardBorder = isCalling
                ? "border-rose-500 bg-rose-500/10 animate-pulse"
                : isOccupied
                ? "border-amber-500/60 bg-amber-500/5"
                : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70";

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
                          : "bg-emerald-500/20 text-emerald-500"
                      }">
                        ${isCalling ? "🔔 PANGGIL / BILL" : isOccupied ? "TERISI" : "KOSONG"}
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
                        <div class="text-sm font-black text-amber-500">${formatRupiah(bill.grand_total || bill.subtotal)}</div>
                      </div>
                    `
                        : `<div class="mt-3 py-4 text-center text-[11px] text-slate-400 italic">Meja siap menerima tamu</div>`
                    }
                  </div>

                  <div class="grid grid-cols-2 gap-1.5 pt-1 text-[11px] font-extrabold">
                    ${
                      bill
                        ? `<button type="button" onclick="window.fnbActions.loadBillToPosCheckout('${bill.id}')" class="col-span-2 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer">💳 Bayar / Tambah Order</button>
                           <button type="button" onclick="window.fnbActions.openSplitBillModal('${bill.id}')" class="py-1.5 rounded-xl bg-purple-500/20 text-purple-600 dark:text-purple-300 hover:bg-purple-500/30 cursor-pointer">✂️ Split</button>
                           <button type="button" onclick="window.fnbActions.openMoveTableModal('${tbl.id}')" class="py-1.5 rounded-xl bg-sky-500/20 text-sky-600 dark:text-sky-300 hover:bg-sky-500/30 cursor-pointer">⇄ Pindah</button>
                           <button type="button" onclick="window.fnbActions.openJoinTableModal('${tbl.id}')" class="py-1.5 rounded-xl bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/30 cursor-pointer">🔗 Gabung</button>
                           <button type="button" onclick="window.fnbActions.openManageBillItemsModal('${bill.id}')" class="py-1.5 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-300 hover:bg-amber-500/30 cursor-pointer">🗑️ Void Item</button>`
                        : `<button type="button" onclick="window.fnbActions.openNewBillForTable('${tbl.id}')" class="col-span-2 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 cursor-pointer">+ Buka Bill Meja</button>`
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
            <p class="text-xs text-slate-400">Buat kode voucher sekali pakai dan paket hemat (misal: Kopi + Croissant Rp 45.000).</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" onclick="window.fnbActions.openAddVoucherModal()" class="px-3.5 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">+ Buat Voucher</button>
            <button type="button" onclick="window.fnbActions.openAddBundleModal()" class="px-3.5 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">+ Buat Paket Combo</button>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <h3 class="text-sm font-black">Kode Voucher Sekali Pakai</h3>
            <div class="space-y-2">
              ${
                vouchers.length === 0
                  ? `<div class="p-6 text-center text-slate-400">Belum ada voucher.</div>`
                  : vouchers
                      .map(
                        (v) => `
                  <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-between gap-2">
                    <div>
                      <div class="font-mono font-black text-emerald-500">${escapeHtml(v.code)}</div>
                      <div class="text-[11px] text-slate-400">Potongan ${formatRupiah(v.discountAmount)} • ${v.used ? "Sudah Dipakai" : "Tersedia"}</div>
                    </div>
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${v.used ? "bg-slate-500/20 text-slate-400" : "bg-emerald-500/20 text-emerald-500"}">${v.used ? "TERPAKAI" : "AKTIF"}</span>
                  </div>
                `
                      )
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
                      .map(
                        (b) => `
                  <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-between gap-2">
                    <div>
                      <div class="font-extrabold">${escapeHtml(b.name)}</div>
                      <div class="text-[11px] text-slate-400">${escapeHtml(b.itemsDesc || "")}</div>
                    </div>
                    <div class="text-right">
                      <div class="font-black text-amber-500">${formatRupiah(b.price)}</div>
                      <button type="button" onclick="window.fnbActions.addBundleToPosCart('${escapeHtml(b.id)}')" class="mt-1 px-2.5 py-1 rounded-lg bg-navy-900 text-cyanbrand-400 font-bold cursor-pointer">+ Masuk Kasir</button>
                    </div>
                  </div>
                `
                      )
                      .join("")
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 10C. HALAMAN STOCK OPNAME CEPAT VIA HP / SCAN
  // ==========================================================================
  function renderQuickStockOpnameView() {
    const container = document.getElementById("module-container");
    if (!container) return;
    const st = getCoreAppState();
    const products = st?.products || [];
    const logs = st?.stockOpnameLogs || [];

    container.innerHTML = `
      <div class="space-y-5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">📦 Stock Opname Cepat via HP / Scanner</h2>
            <p class="text-xs text-slate-400">Sesuaikan stok fisik secara cepat. Selisih otomatis memposting jurnal penyesuaian persediaan.</p>
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div class="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div class="md:col-span-2">
              <label class="block font-bold mb-1">Pilih Produk / Scan Barcode</label>
              <select id="opname-prod-id" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                ${products
                  .map(
                    (p) =>
                      `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (Stok Sistem: ${Number(p.stock || 0)})</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div>
              <label class="block font-bold mb-1">Stok Fisik Aktual</label>
              <input id="opname-actual-qty" type="number" placeholder="0" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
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
      </div>
    `;
  }

  // ==========================================================================
  // 10D. HALAMAN ABSENSI KARYAWAN (CLOCK-IN / CLOCK-OUT) DENGAN SELFIE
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
            <h2 class="text-xl font-black tracking-tight">📸 Absensi Karyawan (Clock-In / Clock-Out Selfie)</h2>
            <p class="text-xs text-slate-400">Rekam kehadiran kasir dengan foto selfie sebelum buka shift, lengkap dengan rekap jam kerja.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" onclick="window.fnbActions.openAttendanceSelfieModal('CLOCK_IN')" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">🟢 Clock-In Selfie</button>
            <button type="button" onclick="window.fnbActions.openAttendanceSelfieModal('CLOCK_OUT')" class="px-4 py-2 rounded-xl bg-rose-600 text-white font-extrabold cursor-pointer">🔴 Clock-Out Selfie</button>
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100 dark:bg-slate-800/80 text-[11px] uppercase font-black">
              <tr>
                <th class="p-3">Foto</th>
                <th class="p-3">Nama Karyawan</th>
                <th class="p-3">Tipe</th>
                <th class="p-3">Waktu</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                logs.length === 0
                  ? `<tr><td colspan="4" class="p-8 text-center text-slate-400">Belum ada data absensi karyawan.</td></tr>`
                  : logs
                      .map(
                        (a) => `
                  <tr>
                    <td class="p-3">${a.photoData ? `<img src="${a.photoData}" class="w-10 h-10 rounded-lg object-cover" />` : "📷"}</td>
                    <td class="p-3 font-extrabold">${escapeHtml(a.staffName)}</td>
                    <td class="p-3"><span class="px-2 py-0.5 rounded-full text-[10px] font-black ${a.type === "CLOCK_IN" ? "bg-emerald-500/20 text-emerald-500" : "bg-rose-500/20 text-rose-500"}">${a.type}</span></td>
                    <td class="p-3 font-mono">${new Date(a.timestamp).toLocaleString("id-ID")}</td>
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
  // 11. DIGITAL SELF-ORDER QR MENU (CUSTOMER VIEW + PRINT QR CARD)
  // ==========================================================================
  function launchCustomerQrOrderScreen() {
    const params = new URLSearchParams(window.location.search);
    const qrTable = params.get("qr_table");
    if (!qrTable) return;

    const qrTenant = (params.get("tenant") || getFnbTenantId()).trim().toUpperCase().replace(/^TENANT_/, "");
    const st = getCoreAppState();
    const products = st?.products || [];
    const storeName = st?.config?.storeName || "Artur POS Cafe & Minimarket";

    let qrCart = [];
    let searchKeyword = "";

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
          <div class="max-w-2xl mx-auto mt-3">
            <input type="text" id="qr-search-input" placeholder="Cari menu favorit Anda..." class="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-cyan-400" />
          </div>
        </header>

        <main id="qr-menu-grid-container" class="max-w-2xl mx-auto p-4 grid grid-cols-1 sm:grid-cols-2 gap-3"></main>

        <div id="qr-bottom-cart-bar" class="fixed bottom-0 inset-x-0 bg-slate-900 border-t border-slate-800 p-3.5 z-40">
          <div class="max-w-2xl mx-auto flex items-center justify-between gap-3">
            <div>
              <div class="text-[11px] text-slate-400">Total Pesanan Anda</div>
              <div id="qr-cart-total-label" class="text-base font-black text-amber-400">Rp 0 (0 item)</div>
            </div>
            <button type="button" id="btn-qr-submit-order" class="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs shadow-lg cursor-pointer">
              🚀 Kirim Pesanan ke Dapur
            </button>
          </div>
        </div>
      </div>
    `;

    const gridContainer = document.getElementById("qr-menu-grid-container");
    const searchInput = document.getElementById("qr-search-input");
    const totalLabel = document.getElementById("qr-cart-total-label");

    function updateCartSummary() {
      const qtyTotal = qrCart.reduce((s, x) => s + x.qty, 0);
      const rpTotal = qrCart.reduce((s, x) => s + x.price * x.qty, 0);
      if (totalLabel) totalLabel.textContent = `${formatRupiah(rpTotal)} (${qtyTotal} item)`;
    }

    function renderQrProductsGrid() {
      if (!gridContainer) return;
      const filtered = products.filter((p) => {
        if (!searchKeyword) return true;
        return (
          String(p.name || "").toLowerCase().includes(searchKeyword) ||
          String(p.category || "").toLowerCase().includes(searchKeyword)
        );
      });

      gridContainer.innerHTML = filtered
        .map((p) => {
          const inCart = qrCart.find((c) => c.id === p.id);
          const qty = inCart ? inCart.qty : 0;
          return `
            <div class="rounded-2xl bg-slate-900 border border-slate-800 p-3.5 flex flex-col justify-between gap-3">
              <div class="flex gap-3">
                ${
                  p.imageUrl
                    ? `<img src="${escapeHtml(p.imageUrl)}" class="w-16 h-16 rounded-xl object-cover shrink-0 bg-slate-800" />`
                    : `<div class="w-16 h-16 rounded-xl bg-slate-800 flex items-center justify-center text-2xl shrink-0">🍽️</div>`
                }
                <div class="min-w-0">
                  <div class="font-extrabold text-sm truncate">${escapeHtml(p.name)}</div>
                  <div class="text-[11px] text-slate-400 line-clamp-2 mt-0.5">${escapeHtml(p.description || p.category || "")}</div>
                  <div class="text-sm font-black text-cyan-400 mt-1">${formatRupiah(p.price)}</div>
                </div>
              </div>
              <div class="flex items-center justify-end gap-2">
                ${
                  qty > 0
                    ? `<button type="button" data-dec="${p.id}" class="w-8 h-8 rounded-lg bg-slate-800 font-black text-base cursor-pointer">-</button>
                       <span class="font-black text-sm px-2">${qty}</span>`
                    : ""
                }
                <button type="button" data-inc="${p.id}" class="px-3.5 py-1.5 rounded-xl bg-cyan-500 text-slate-950 font-black text-xs cursor-pointer">
                  + Tambah
                </button>
              </div>
            </div>
          `;
        })
        .join("");

      gridContainer.querySelectorAll("[data-inc]").forEach((btn) => {
        btn.onclick = () => {
          const prod = products.find((x) => String(x.id) === String(btn.getAttribute("data-inc")));
          if (!prod) return;
          const existing = qrCart.find((c) => c.id === prod.id);
          if (existing) existing.qty += 1;
          else qrCart.push({ id: prod.id, productId: prod.id, name: prod.name, price: Number(prod.price || 0), qty: 1 });
          updateCartSummary();
          renderQrProductsGrid();
        };
      });

      gridContainer.querySelectorAll("[data-dec]").forEach((btn) => {
        btn.onclick = () => {
          const id = btn.getAttribute("data-dec");
          const idx = qrCart.findIndex((c) => String(c.id) === String(id));
          if (idx >= 0) {
            qrCart[idx].qty -= 1;
            if (qrCart[idx].qty <= 0) qrCart.splice(idx, 1);
          }
          updateCartSummary();
          renderQrProductsGrid();
        };
      });
    }

    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        searchKeyword = String(e.target.value || "").trim().toLowerCase();
        renderQrProductsGrid();
      });
    }

    const callBtn = document.getElementById("btn-qr-call-waiter");
    if (callBtn) {
      callBtn.onclick = async () => {
        const sb = getSupaClient();
        if (!sb) return;
        callBtn.disabled = true;
        callBtn.textContent = "⏳ Memanggil Pelayan...";
        const now = new Date().toISOString();
        const tblId = `${qrTenant}-TBL-${String(qrTable).padStart(2, "0")}`;
        await sb.from("artur_tables").upsert(
          {
            id: tblId,
            tenant_id: qrTenant,
            table_number: String(qrTable),
            status: "MENUNGGU_BILL",
            updated_at: now
          },
          { onConflict: "id" }
        );
        callBtn.textContent = "✅ Pelayan Sudah Dipanggil!";
        setTimeout(() => {
          callBtn.disabled = false;
          callBtn.textContent = "🔔 Panggil / Minta Bill";
        }, 5000);
      };
    }

    const submitBtn = document.getElementById("btn-qr-submit-order");
    if (submitBtn) {
      submitBtn.onclick = async () => {
        if (!qrCart.length) return;
        const sb = getSupaClient();
        if (!sb) return;
        submitBtn.disabled = true;
        submitBtn.textContent = "⏳ Mengirim ke Dapur...";

        const now = new Date().toISOString();
        const billId = `BILL-QR-${Date.now()}`;
        const subtotal = qrCart.reduce((s, x) => s + x.price * x.qty, 0);

        await sb.from("artur_open_bills").upsert(
          {
            id: billId,
            tenant_id: qrTenant,
            table_id: `${qrTenant}-TBL-${String(qrTable).padStart(2, "0")}`,
            table_number: String(qrTable),
            customer_name: `Tamu QR Meja ${qrTable}`,
            status: "OPEN",
            source: "QR_SELF_ORDER",
            has_unread_qr_order: true,
            items_json: qrCart,
            subtotal,
            grand_total: subtotal,
            opened_at: now,
            updated_at: now
          },
          { onConflict: "id" }
        );

        const kdsTickets = createMultiStationKdsTickets({
          tenantId: qrTenant,
          billId,
          tableNumber: String(qrTable),
          orderType: "QR_ORDER",
          items: qrCart,
          notes: `Self-Order QR Meja ${qrTable}`,
          now
        });
        if (kdsTickets.length > 0) {
          await sb.from("artur_kds_orders").upsert(kdsTickets, { onConflict: "id" });
        }

        qrCart = [];
        updateCartSummary();
        renderQrProductsGrid();
        submitBtn.disabled = false;
        submitBtn.textContent = "✅ Pesanan Terkirim ke Dapur!";
        setTimeout(() => {
          submitBtn.textContent = "🚀 Kirim Pesanan ke Dapur";
        }, 4000);
      };
    }

    renderQrProductsGrid();
  }

  // ==========================================================================
  // 12. AKSI INTERAKTIF GLOBAL (window.fnbActions)
  // ==========================================================================
  window.fnbActions = {
    setTableAreaFilter(area) {
      fnbState.activeTableAreaFilter = area || "ALL";
      renderFnbTablesView();
    },

    acknowledgeAlertAndOpenTable(tableNumber, billId) {
      document.getElementById("fnb-floating-alert-banner")?.remove();
      const tbl = fnbState.tables.find((t) => String(t.table_number) === String(tableNumber));
      if (tbl && tbl.status === "MENUNGGU_BILL") {
        tbl.status = billId ? "TERISI" : "KOSONG";
        tbl.updated_at = new Date().toISOString();
        syncTablesToCloud([tbl]);
      }
      if (billId) {
        const bill = fnbState.openBills.find((b) => b.id === billId);
        if (bill) {
          bill.has_unread_qr_order = false;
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
      if (sb) sb.from("artur_tables").delete().eq("id", tableId).then(() => {}).catch(() => {});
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
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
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
      tgtBill.subtotal = mergedItems.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
      tgtBill.grand_total = tgtBill.subtotal;
      tgtBill.updated_at = now;

      srcBill.status = "MERGED";
      srcBill.has_unread_qr_order = false;
      srcBill.updated_at = now;
      fnbState.recentlyPaidBillIds.set(srcBill.id, Date.now());

      srcTbl.status = "KOSONG";
      srcTbl.active_bill_id = null;
      srcTbl.merged_into_table_id = tgtTbl.id;
      srcTbl.updated_at = now;

      tgtTbl.status = "TERISI";
      tgtTbl.active_bill_id = tgtBill.id;
      tgtTbl.updated_at = now;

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
      bill.grand_total = bill.subtotal;
      bill.updated_at = new Date().toISOString();

      if (isCookedWaste) {
        postVoidWasteJournal({ item: removed, tableNumber: bill.table_number });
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
              <button type="button" onclick="window.fnbActions.commitCartToTable('${t.id}')" class="p-3 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-amber-500 text-center font-black cursor-pointer">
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

      const clonedItems = JSON.parse(JSON.stringify(currentCart));
      bill.items_json = [...(bill.items_json || []), ...clonedItems];
      bill.subtotal = bill.items_json.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
      bill.grand_total = bill.subtotal;
      bill.updated_at = now;

      tbl.status = "TERISI";
      tbl.active_bill_id = bill.id;
      tbl.updated_at = now;

      const kdsTickets = createMultiStationKdsTickets({
        tenantId: tenant,
        billId: bill.id,
        tableNumber: tbl.table_number,
        orderType: "DINE_IN",
        items: clonedItems,
        notes: `Meja ${tbl.table_number}`,
        now
      });
      kdsTickets.forEach((tkt) => fnbState.kdsOrders.unshift(tkt));

      if (typeof cart !== "undefined") cart.length = 0;
      if (Array.isArray(window.cart)) window.cart.length = 0;
      fnbState.activeBillIdForPos = null;

      saveFnbLocalCache();
      syncFnbToCloud(bill, kdsTickets[0] || null);
      if (kdsTickets.length > 1) {
        const sb = getSupaClient();
        if (sb) sb.from("artur_kds_orders").upsert(kdsTickets, { onConflict: "id" }).then(() => {}).catch(() => {});
      }

      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      rerenderPosScreen();
      if (typeof showToast === "function") {
        showToast(`Pesanan tersimpan di Meja ${tbl.table_number} & dikirim ke KDS!`, "success");
      }
    },

    loadBillToPosCheckout(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill) return;

      const items = JSON.parse(JSON.stringify(bill.items_json || []));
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
      if (sb) sb.from("artur_kds_orders").upsert(tickets, { onConflict: "id" }).then(() => {}).catch(() => {});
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
      if (sb) sb.from("artur_kds_orders").upsert(ord, { onConflict: "id" }).then(() => {}).catch(() => {});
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
          <h3 class="text-base font-black">+ Buat Voucher Sekali Pakai</h3>
          <input id="inp-voucher-code" type="text" placeholder="Contoh: HEMAT10K" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono uppercase" />
          <input id="inp-voucher-amount" type="number" placeholder="Nominal potongan (Rp)" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
          <div class="flex justify-end gap-2">
            <button type="button" onclick="window.fnbActions.saveNewVoucher()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">Simpan Voucher</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveNewVoucher() {
      const code = document.getElementById("inp-voucher-code")?.value.trim().toUpperCase();
      const amount = Number(document.getElementById("inp-voucher-amount")?.value || 0);
      if (!code || amount <= 0) return;
      const st = getCoreAppState();
      if (!Array.isArray(st.vouchers)) st.vouchers = [];
      st.vouchers.unshift({ id: "VCR-" + Date.now(), code, discountAmount: amount, used: false });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
    },

    openApplyVoucherModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">🎟️ Gunakan Kode Voucher</h3>
          <input id="inp-use-voucher-code" type="text" placeholder="Masukkan kode voucher..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono uppercase" />
          <div class="flex justify-end gap-2">
            <button type="button" onclick="window.fnbActions.applyVoucherToCart()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-extrabold cursor-pointer">Gunakan</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    applyVoucherToCart() {
      const code = document.getElementById("inp-use-voucher-code")?.value.trim().toUpperCase();
      const st = getCoreAppState();
      const v = (st?.vouchers || []).find((x) => x.code === code && !x.used);
      if (!v) {
        if (typeof showToast === "function") showToast("Voucher tidak ditemukan atau sudah dipakai!", "warning");
        return;
      }
      v.used = true;
      const targetCart = typeof cart !== "undefined" ? cart : window.cart;
      if (Array.isArray(targetCart)) {
        targetCart.push({
          id: v.id,
          name: `Voucher ${v.code}`,
          price: -Number(v.discountAmount),
          qty: 1
        });
      }
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      rerenderPosScreen();
      if (typeof showToast === "function") showToast(`Voucher ${v.code} (-${formatRupiah(v.discountAmount)}) berhasil dipakai!`, "success");
    },

    openAddBundleModal() {
      if (typeof openModal !== "function") return;
      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <h3 class="text-base font-black">+ Buat Paket Combo Menu</h3>
          <input id="inp-bundle-name" type="text" placeholder="Contoh: Paket Kopi + Croissant" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
          <input id="inp-bundle-desc" type="text" placeholder="Isi paket..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
          <input id="inp-bundle-price" type="number" placeholder="Harga paket (Rp)" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
          <div class="flex justify-end gap-2">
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
      if (!name || price <= 0) return;
      const st = getCoreAppState();
      if (!Array.isArray(st.comboBundles)) st.comboBundles = [];
      st.comboBundles.unshift({ id: "BND-" + Date.now(), name, itemsDesc, price });
      persistCoreStateToCloud();
      updateSidebarBadges();
      if (typeof closeModal === "function") closeModal();
      renderVouchersAndBundlesView();
    },

    addBundleToPosCart(bundleId) {
      const st = getCoreAppState();
      const b = (st?.comboBundles || []).find((x) => x.id === bundleId);
      if (!b) return;
      const targetCart = typeof cart !== "undefined" ? cart : window.cart;
      if (Array.isArray(targetCart)) {
        targetCart.push({ id: b.id, name: b.name, price: b.price, qty: 1 });
      }
      fnbState.isAddonViewActive = false;
      if (typeof switchModule === "function") switchModule("pos");
      rerenderPosScreen();
      if (typeof showToast === "function") showToast(`Paket "${b.name}" ditambahkan ke kasir!`, "success");
    },

    submitQuickStockOpname() {
      const st = getCoreAppState();
      const prodId = document.getElementById("opname-prod-id")?.value;
      const actualQty = Number(document.getElementById("opname-actual-qty")?.value);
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

      // Otomatis buat jurnal penyesuaian persediaan bila ada selisih
      postStockOpnameAdjustmentJournal({ product: prod, diffQty: diff });

      persistCoreStateToCloud();
      updateSidebarBadges();
      renderQuickStockOpnameView();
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
            <button type="button" onclick="window.fnbActions.saveAttendanceSelfie('${type}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold cursor-pointer">Simpan Absensi</button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    },

    saveAttendanceSelfie(type) {
      const staffName = document.getElementById("inp-att-name")?.value.trim();
      if (!staffName) return;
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

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-black">📸 Foto, Modifier, Grosir, UoM &amp; KDS</h3>
              <p class="text-[11px] text-slate-400">${escapeHtml(prod.name)}</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg">✕</button>
          </div>

          <div class="space-y-3 max-h-[70vh] overflow-y-auto pr-1">
            <div>
              <label class="font-bold block mb-1">URL Gambar Menu / Foto Produk</label>
              <input id="input-menu-image-url" type="text" value="${escapeHtml(
                prod.imageUrl || ""
              )}" placeholder="https://..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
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

            <div class="grid grid-cols-2 gap-3 p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70">
              <div>
                <label class="font-bold block mb-1">Grosir Min. Qty</label>
                <input id="input-wholesale-min" type="number" value="${Number(prod.wholesaleMinQty || 0)}" placeholder="Misal: 6" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono" />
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

      const addModBtn = document.getElementById("btn-add-modifier-row");
      if (addModBtn) {
        addModBtn.onclick = () => {
          draftModifiers.push({ name: "", price: 0 });
          renderModifierRows();
        };
      }

      const urlInput = document.getElementById("input-menu-image-url");
      if (urlInput) {
        urlInput.oninput = (e) => {
          pendingImageDataUrl = e.target.value.trim();
        };
      }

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

          persistCoreStateToCloud();
          rerenderPosScreen();
          if (typeof showToast === "function") {
            showToast(`Pengaturan "${prod.name}" (Foto, Modifier, Grosir & UoM) tersimpan!`, "success");
          }
          if (typeof closeModal === "function") closeModal();
        };
      }
    }
  };

  // ==========================================================================
  // 13. HOOK CHECKOUT KASIR & DOM WATCHER + BOOTSTRAP
  // ==========================================================================
  function hookCorePosFunctions() {
    if (!document._fnbSidebarGuardAttached) {
      document.addEventListener("click", (ev) => {
        const navBtn = ev.target.closest("#sidebar-nav button, #sidebar-nav a");
        if (!navBtn) return;
        const btnId = navBtn.id || "";
        const isCustomAddonBtn =
          btnId === "nav-btn-fnb_tables" ||
          btnId === "nav-btn-fnb_kds" ||
          btnId === "nav-btn-crm_members" ||
          btnId === "nav-btn-fnb_vouchers" ||
          btnId === "nav-btn-fnb_stock_opname" ||
          btnId === "nav-btn-fnb_attendance";

        if (!isCustomAddonBtn) {
          fnbState.isAddonViewActive = false;
          window.currentTab = "pos";
          try {
            if (typeof currentTab !== "undefined") currentTab = "pos";
          } catch (e) {}
          document
            .querySelectorAll(
              "#nav-btn-fnb_tables, #nav-btn-fnb_kds, #nav-btn-crm_members, #nav-btn-fnb_vouchers, #nav-btn-fnb_stock_opname, #nav-btn-fnb_attendance"
            )
            .forEach((b) => {
              b.classList.remove("bg-cyanbrand-500", "text-navy-950", "font-black");
            });
        }
      }, true);
      document._fnbSidebarGuardAttached = true;
    }

    if (typeof window.switchModule === "function" && !window.switchModule._fnbTabSyncHooked) {
      const origSwitchModule = window.switchModule;
      window.switchModule = function (moduleName) {
        const customIds = ["fnb_tables", "fnb_kds", "crm_members", "fnb_vouchers", "fnb_stock_opname", "fnb_attendance"];
        if (moduleName && !customIds.includes(moduleName)) {
          fnbState.isAddonViewActive = false;
          window.currentTab = moduleName;
          try {
            if (typeof currentTab !== "undefined") currentTab = moduleName;
          } catch (e) {}
          document
            .querySelectorAll(
              "#nav-btn-fnb_tables, #nav-btn-fnb_kds, #nav-btn-crm_members, #nav-btn-fnb_vouchers, #nav-btn-fnb_stock_opname, #nav-btn-fnb_attendance"
            )
            .forEach((b) => {
              b.classList.remove("bg-cyanbrand-500", "text-navy-950", "font-black");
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

        const res = origCheckout.apply(this, arguments);

        setTimeout(() => {
          const updatedSt = getCoreAppState();
          const newTx = (updatedSt?.transactions || [])[0];
          if (newTx && (updatedSt?.transactions || []).length > prevTxCount) {
            const loyaltyResult = processMemberLoyaltyOnCheckout(newTx);
            postFnbAccountingJournal(newTx);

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
                  if (sb) {
                    sb.from("artur_kds_orders").upsert(counterTickets, { onConflict: "id" }).then(() => {}).catch(() => {});
                  }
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
          }
        }, 120);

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
      checkFnbTenantChangeAndResync();
      pullFnbFromCloud();
      updateSidebarBadges();
    }, 4000);
  }

  function initArturFnbModule() {
    if (fnbState.initialized) return;
    fnbState.initialized = true;

    const params = new URLSearchParams(window.location.search);
    if (params.get("qr_table")) {
      launchCustomerQrOrderScreen();
      return;
    }

    fnbState.activeTenantId = getFnbTenantId();
    loadFnbLocalCache();
    ensureFnbAccountingCoa();
    ensureCrmLoyaltyStore();
    syncHybridModeWithLicense();
    verifyPosAccessFromCloud(fnbState.activeTenantId);
    setupAudioAutoUnlock();
    injectSidebarNavigation();
    injectHybridModeHeaderControl();
    hookCorePosFunctions();
    startPersistentDomWatcher();
    setupFnbSupabaseRealtime();

    pullFnbFromCloud().then(() => {
      seedDefaultTablesIfEmpty();
      updateSidebarBadges();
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
