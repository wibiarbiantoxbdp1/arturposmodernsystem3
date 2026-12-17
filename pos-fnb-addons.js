/* ============================================================================
- ARTUR POS — F&B, KDS, QR SELF-ORDER, CRM LOYALTY & HYBRID RETAIL+F&B ADD-ON
- File: pos-fnb-addons.js (Lengkap Utuh — Tinggal Timpa / Replace)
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
    tables: [],
    openBills: [],
    kdsOrders: [],
    activeBillIdForPos: null,
    splitPartialContext: null,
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
  // 2A. KONTROL LISENSI HYBRID (RPC verify_pos_access) & DETEKSI DIVISI ITEM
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
        return data;
      }
    } catch (e) {}
    return null;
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
  // 2B. ENGINE JURNAL AKUNTANSI STANDAR HYBRID (RITEL & F&B TERPISAH)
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

  // ==========================================================================
  // 3. SISTEM NOTIFIKASI SUARA LONCENG & BANNER ALERT VISUAL (CALL & QR ORDER)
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
        billRes.data.forEach((cloudBill) => {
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

        const nowMs = Date.now();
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
  // 5. CRM LOYALTY & POIN MEMBER
  // ==========================================================================
  function ensureCrmLoyaltyStore() {
    const st = getCoreAppState();
    if (!st) return;
    if (!Array.isArray(st.members)) st.members = [];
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
  // 6. KDS MULTI-STATION TICKET BUILDER & OPEN BILL LOGIC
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

  function finalizePaidOpenBill(billId) {
    const bill = fnbState.openBills.find((b) => b.id === billId);
    if (bill) {
      bill.status = "PAID";
      bill.has_unread_qr_order = false;
      bill.updated_at = new Date().toISOString();
    }

    fnbState.tables.forEach((t) => {
      if (t.active_bill_id === billId) {
        t.status = "KOSONG";
        t.active_bill_id = null;
        t.merged_into_table_id = null;
        t.updated_at = new Date().toISOString();
      }
    });

    fnbState.activeBillIdForPos = null;
    saveFnbLocalCache();
    syncFnbToCloud(bill, null);
    updateSidebarBadges();
  }

  function finalizePartialSplitBillPayment() {
    const ctx = fnbState.splitPartialContext;
    if (!ctx) return;
    const bill = fnbState.openBills.find((b) => b.id === ctx.billId);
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
        finalizePaidOpenBill(bill.id);
      } else {
        bill.items_json = remaining;
        bill.subtotal = remaining.reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
        bill.grand_total = bill.subtotal;
        bill.updated_at = new Date().toISOString();
        saveFnbLocalCache();
        syncFnbToCloud(bill, null);
      }
    }
    fnbState.splitPartialContext = null;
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
      { id: "crm_members", icon: "👑", label: "CRM Loyalty & Poin", badgeId: "badge-crm-members" }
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
  }

  function updateSidebarBadges() {
    const activeBills = fnbState.openBills.filter((b) => b.status === "OPEN").length;
    const activeKds = fnbState.kdsOrders.filter((k) => k.status !== "SELESAI").length;
    const membersCount = (getCoreAppState()?.members || []).length;

    const bTbl = document.getElementById("badge-fnb-tables");
    const bKds = document.getElementById("badge-fnb-kds");
    const bCrm = document.getElementById("badge-crm-members");
    if (bTbl) bTbl.textContent = String(activeBills);
    if (bKds) bKds.textContent = String(activeKds);
    if (bCrm) bCrm.textContent = String(membersCount);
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
      btn.textContent = "📸 Foto & Varian";
      btn.onclick = () => window.fnbActions.openMenuMediaAndDivisionModal(prod.id);
      actionCell.appendChild(btn);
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
  // 8. HALAMAN DENAH MEJA & OPEN BILL
  // ==========================================================================
  function renderFnbTablesView() {
    const container = document.getElementById("module-container");
    if (!container) return;

    const tables = fnbState.tables;
    const openBills = fnbState.openBills.filter((b) => b.status === "OPEN");

    container.innerHTML = `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">🪑 Denah Meja, Open Bill &amp; QR Self-Order</h2>
            <p class="text-xs text-slate-400">Kelola meja dine-in, cetak QR menu meja, gabung meja, atau split bill pembayaran.</p>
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
                        ? `<button type="button" onclick="window.fnbActions.loadBillToPosCheckout('${bill.id}')" class="col-span-2 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer">💳 Bayar / Tambah Order</button>`
                        : `<button type="button" onclick="window.fnbActions.openNewBillForTable('${tbl.id}')" class="col-span-2 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 cursor-pointer">+ Buka Bill Meja</button>`
                    }
                    <button type="button" onclick="window.fnbActions.openTableQrModal('${tbl.table_number}')" class="py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer">
                      📱 QR Menu
                    </button>
                    ${
                      isCalling
                        ? `<button type="button" onclick="window.fnbActions.clearTableCallStatus('${tbl.id}')" class="py-1.5 rounded-xl bg-rose-500 text-white cursor-pointer">✓ Selesai Panggil</button>`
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
  // 10. HALAMAN CRM LOYALTY & POIN MEMBER
  // ==========================================================================
  function renderCrmMembersView() {
    const container = document.getElementById("module-container");
    if (!container) return;
    const st = getCoreAppState();
    const members = st?.members || [];

    container.innerHTML = `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-xl font-black tracking-tight">👑 CRM Member &amp; Poin Loyalty</h2>
            <p class="text-xs text-slate-400">Kelola data pelanggan setia, akumulasi poin belanja, dan riwayat kunjungan.</p>
          </div>
          <button type="button" onclick="window.fnbActions.openAddMemberModal()" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 text-xs font-extrabold shadow cursor-pointer">
            + Daftar Member Baru
          </button>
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
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                members.length === 0
                  ? `<tr><td colspan="5" class="p-8 text-center text-slate-400">Belum ada data member terdaftar.</td></tr>`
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
      let bill = fnbState.openBills.find((b) => b.id === tbl.active_bill_id && b.status === "OPEN");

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

    openMenuMediaAndDivisionModal(productId) {
      const st = getCoreAppState();
      const prod = (st?.products || []).find((p) => String(p.id) === String(productId));
      if (!prod || typeof openModal !== "function") return;

      let pendingImageDataUrl = prod.imageUrl || "";

      openModal(
        `
        <div class="p-6 space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-black">📸 Foto, Divisi Bisnis &amp; KDS Menu</h3>
              <p class="text-[11px] text-slate-400">${escapeHtml(prod.name)}</p>
            </div>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg">✕</button>
          </div>

          <div class="space-y-3">
            <div>
              <label class="font-bold block mb-1">URL Gambar Menu / Foto Produk</label>
              <input id="input-menu-image-url" type="text" value="${escapeHtml(
                prod.imageUrl || ""
              )}" placeholder="https://..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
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
              <button type="button" id="btn-save-menu-media" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 font-extrabold shadow cursor-pointer">Simpan Foto &amp; Info</button>
            </div>
          </div>
        </div>
      `,
        "max-w-lg"
      );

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

          persistCoreStateToCloud();
          rerenderPosScreen();
          if (typeof showToast === "function") {
            showToast(`Pengaturan menu "${prod.name}" (${prod.itemDivision}) tersimpan!`, "success");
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
    // 1. Global listener di sidebar: begitu user klik menu bawaan POS mana pun,
    //    langsung matikan flag isAddonViewActive agar KDS / Meja tidak pernah balik lagi.
    if (!document._fnbSidebarGuardAttached) {
      document.addEventListener("click", (ev) => {
        const navBtn = ev.target.closest("#sidebar-nav button, #sidebar-nav a");
        if (!navBtn) return;
        const btnId = navBtn.id || "";
        const isCustomAddonBtn =
          btnId === "nav-btn-fnb_tables" ||
          btnId === "nav-btn-fnb_kds" ||
          btnId === "nav-btn-crm_members";

        if (!isCustomAddonBtn) {
          fnbState.isAddonViewActive = false;
          window.currentTab = "pos";
          try {
            if (typeof currentTab !== "undefined") currentTab = "pos";
          } catch (e) {}
          document.querySelectorAll("#nav-btn-fnb_tables, #nav-btn-fnb_kds, #nav-btn-crm_members").forEach((b) => {
            b.classList.remove("bg-cyanbrand-500", "text-navy-950", "font-black");
          });
        }
      }, true);
      document._fnbSidebarGuardAttached = true;
    }

    // 2. Hook switchModule jika tersedia di window
    if (typeof window.switchModule === "function" && !window.switchModule._fnbTabSyncHooked) {
      const origSwitchModule = window.switchModule;
      window.switchModule = function (moduleName) {
        if (moduleName && moduleName !== "fnb_tables" && moduleName !== "fnb_kds" && moduleName !== "crm_members") {
          fnbState.isAddonViewActive = false;
          window.currentTab = moduleName;
          try {
            if (typeof currentTab !== "undefined") currentTab = moduleName;
          } catch (e) {}
          document.querySelectorAll("#nav-btn-fnb_tables, #nav-btn-fnb_kds, #nav-btn-crm_members").forEach((b) => {
            b.classList.remove("bg-cyanbrand-500", "text-navy-950", "font-black");
          });
        }
        return origSwitchModule.apply(this, arguments);
      };
      window.switchModule._fnbTabSyncHooked = true;
    }

    // 3. Hook completeCheckout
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
