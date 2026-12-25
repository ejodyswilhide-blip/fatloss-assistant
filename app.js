/*
 * 轻膳守卫 · FitMeal Guard 前端交互与状态管理
 * 依赖：window.FITMEAL_DATA (embedded_data.js)、window.FitMealEngine (engine.js)
 */
(function () {
  "use strict";

  const DATA = window.FITMEAL_DATA;
  const ENGINE = window.FitMealEngine;
  const KB_ITEMS = (DATA && DATA.kb && DATA.kb.items) || [];
  const GUARDRAILS = (DATA && DATA.guardrails) || { rules: [], budget_thresholds: {} };
  const PROMPT_V2_TPL = (DATA && DATA.promptV2Template) || "";

  const LS_API_KEY = "fitmeal_api_config_v1";

  // 公开共享的 Cloudflare Worker 代理地址（不含任何密钥！所有人打开默认离线，可一键切换在线 DeepSeek API）
  const DEFAULT_PROXY_URL = "https://fitmeal-guard-proxy.ejodyswilhide.workers.dev";

  const API_PRESETS = {
    deepseek: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
    siliconflow: { baseUrl: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V3" },
    qwen: { baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" }
  };

  const state = {
    activeTab: "single",
    currentPage: "input",
    currentResult: null,
    kbCategory: "全部",
    apiConfig: loadApiConfig(),
    serverProxy: { available: false, keyConfigured: false, baseUrl: "", model: "" }
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function loadApiConfig() {
    const def = {
      enabled: false, // 严格默认离线模式
      proxyUrl: DEFAULT_PROXY_URL,
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: ""
    };
    try {
      const raw = localStorage.getItem(LS_API_KEY);
      if (!raw) return def;
      const parsed = JSON.parse(raw);
      return {
        ...def,
        ...parsed,
        // 页面每次打开默认保持离线；仅在本次会话内由用户手动点击切换在线 API
        enabled: false,
        proxyUrl: (parsed.proxyUrl || "").trim() || DEFAULT_PROXY_URL
      };
    } catch (_e) {
      return def;
    }
  }

  function getActiveProxyUrl() {
    return (state.apiConfig.proxyUrl || DEFAULT_PROXY_URL || "").trim().replace(/\/$/, "");
  }

  function hasEffectiveOnlineKey() {
    return Boolean(
      getActiveProxyUrl() ||
      state.apiConfig.apiKey ||
      (state.serverProxy.available && state.serverProxy.keyConfigured)
    );
  }

  function isOnlineModeActive() {
    return Boolean(state.apiConfig.enabled && hasEffectiveOnlineKey());
  }

  function updateServerProxyBanner() {
    const el = $("serverProxyStatus");
    if (!el) return;
    const remoteProxy = getActiveProxyUrl();
    if (remoteProxy) {
      el.className = "inline-notice ok";
      el.textContent = `已配置共享安全代理（${remoteProxy}）：默认仍保持离线模式，点击顶部「在线 API」即可免填 Key 使用。`;
    } else if (state.serverProxy.available && state.serverProxy.keyConfigured) {
      el.className = "inline-notice ok";
      el.textContent = "已检测到本地 .env 中的 API Key（由 web/server.py 安全转发）：默认保持离线，点击顶部「在线 API」即可启用。";
    } else if (state.serverProxy.available) {
      el.className = "inline-notice warn";
      el.textContent = "已连接本地代理 web/server.py（免跨域）；暂未检测到 .env Key，可在下方直接填写或写入项目根目录 .env。";
    } else {
      el.className = "inline-notice hidden";
      el.textContent = "";
    }
  }

  async function detectServerProxy() {
    const remoteProxy = getActiveProxyUrl();
    if (remoteProxy) {
      try {
        const resp = await fetch(`${remoteProxy}/api/config`, { cache: "no-store" });
        if (resp.ok) {
          const cfg = await resp.json();
          if (cfg && cfg.proxyAvailable) {
            state.serverProxy = {
              available: true,
              keyConfigured: Boolean(cfg.serverKeyConfigured),
              baseUrl: "",
              model: cfg.model || "deepseek-chat",
              provider: cfg.provider || "cloudflare-worker"
            };
            updateServerProxyBanner();
            updateModeBadge();
            return;
          }
        }
      } catch (_err) {
        // 忽略探测异常，仍保持离线默认模式
      }
    }

    if (window.location.protocol !== "http:" && window.location.protocol !== "https:") {
      return;
    }
    try {
      const resp = await fetch("/api/config", { cache: "no-store" });
      if (!resp.ok) return;
      const cfg = await resp.json();
      if (!cfg || !cfg.proxyAvailable) return;
      state.serverProxy = {
        available: true,
        keyConfigured: Boolean(cfg.serverKeyConfigured),
        baseUrl: cfg.baseUrl || "https://api.deepseek.com/v1",
        model: cfg.model || "deepseek-chat"
      };
      if (!state.apiConfig.baseUrl) state.apiConfig.baseUrl = state.serverProxy.baseUrl;
      if (!state.apiConfig.model) state.apiConfig.model = state.serverProxy.model;
      // 注意：遵循“始终默认离线”约定，探测到代理后绝不自动切到在线模式
      updateServerProxyBanner();
      updateModeBadge();
    } catch (_err) {
      // 静态打开或非 server.py 启动，静默忽略
    }
  }

  async function requestLlmChat(messages, opts) {
    const o = opts || {};
    const proxyUrl = (o.proxyUrl !== undefined ? o.proxyUrl : getActiveProxyUrl()).trim().replace(/\/$/, "");
    const baseUrl = (o.baseUrl !== undefined ? o.baseUrl : state.apiConfig.baseUrl).trim() || "https://api.deepseek.com/v1";
    const model = (o.model !== undefined ? o.model : state.apiConfig.model).trim() || "deepseek-chat";
    const apiKey = (o.apiKey !== undefined ? o.apiKey : state.apiConfig.apiKey).trim();
    const temperature = o.temperature !== undefined ? o.temperature : 0.2;
    const maxTokens = o.maxTokens !== undefined ? o.maxTokens : 320;

    // 1. 优先走远程 Cloudflare Worker 共享代理（若未手填自定义 Key）
    if (proxyUrl && !apiKey) {
      let resp;
      try {
        resp = await fetch(`${proxyUrl}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages, temperature, max_tokens: maxTokens })
        });
      } catch (netErr) {
        throw new Error(`无法连接共享代理（${netErr.message}），请检查网络或切换回离线模式。`);
      }
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${resp.status}`);
      }
      return {
        content: json.content || "",
        latencyMs: json.latencyMs || 0,
        model: json.model || model,
        usage: json.usage || null,
        via: "worker"
      };
    }

    // 2. 其次走本地 server.py 同源代理
    if (state.serverProxy.available && state.serverProxy.provider !== "cloudflare-worker") {
      const resp = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages, baseUrl, model, apiKey, temperature, max_tokens: maxTokens })
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${resp.status}`);
      }
      return {
        content: json.content || "",
        latencyMs: json.latencyMs || 0,
        model: json.model || model,
        usage: json.usage || null,
        via: "proxy"
      };
    }

    // 3. 最后走浏览器直连（用户自填 Key）
    if (!apiKey) {
      throw new Error("未配置共享代理或 API Key。请点击「API 设置」填入 Key，或配置 Cloudflare Worker 代理地址。");
    }
    const t0 = performance.now();
    let resp;
    try {
      resp = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({ model, temperature, max_tokens: maxTokens, messages })
      });
    } catch (netErr) {
      throw new Error(`直连失败（${netErr.message}）。若遇浏览器跨域限制，请使用共享代理或本地 python web/server.py。`);
    }
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      throw new Error(`HTTP ${resp.status}${errText ? "：" + errText.slice(0, 120) : ""}`);
    }
    const json = await resp.json();
    const content = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    return {
      content: content || "",
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      model: json.model || model,
      usage: json.usage || null,
      via: "direct"
    };
  }

  function saveApiConfig(cfg) {
    state.apiConfig = cfg;
    try {
      localStorage.setItem(LS_API_KEY, JSON.stringify(cfg));
    } catch (_e) {
      // 忽略无痕模式存储限制
    }
    updateModeBadge();
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2400);
  }

  function updateModeBadge() {
    const offBtn = $("toggleOfflineBtn");
    const onBtn = $("toggleOnlineBtn");
    if (!offBtn || !onBtn) return;
    const online = isOnlineModeActive();
    offBtn.classList.toggle("active-offline", !online);
    onBtn.classList.toggle("active-online", online);
    onBtn.textContent = online ? "AI 估算 · 已开" : "AI 估算";
  }

  function getBudgetState() {
    const dailyBudget = Number($("dailyBudget").value) || 0;
    const eatenKcal = Number($("eatenKcal").value) || 0;
    const proteinTarget = Number($("proteinTarget").value) || 0;
    const proteinEaten = Number($("proteinEaten").value) || 0;
    return {
      dailyBudget,
      eatenKcal,
      remainingKcal: Math.max(0, dailyBudget - eatenKcal),
      proteinTarget,
      proteinEaten,
      proteinGap: Math.round(Math.max(0, proteinTarget - proteinEaten) * 10) / 10
    };
  }

  function updateBudgetUI() {
    const b = getBudgetState();
    const pill = $("budgetRemainPill");
    const notice = $("budgetNotice");
    const check = ENGINE.checkBudgetThreshold(b.dailyBudget, GUARDRAILS.budget_thresholds);

    pill.textContent = `剩余 ${b.remainingKcal} kcal · 蛋白缺口 ${b.proteinGap.toFixed(1)} g`;
    pill.className = "pill";
    if (check.level === "hard_block") {
      pill.classList.add("pill-red");
      notice.className = "inline-notice danger";
      notice.textContent = check.message;
    } else if (check.level === "warning") {
      pill.classList.add("pill-amber");
      notice.className = "inline-notice warn";
      notice.textContent = check.message;
    } else {
      pill.classList.add("pill-green");
      notice.className = "inline-notice hidden";
      notice.textContent = "";
    }
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("panelSingle").classList.toggle("active", tab === "single");
    $("panelCompare").classList.toggle("active", tab === "compare");
    $("panelBudget").classList.toggle("active", tab === "budget");
  }

  function goToPage(page) {
    state.currentPage = page;
    $("pageInput").classList.toggle("active", page === "input");
    $("pageResult").classList.toggle("active", page === "result");
    $("pageGuardrail").classList.toggle("active", page === "guardrail");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function riskBadgeHtml(risk) {
    if (risk === "高") return `<span class="risk-badge risk-high">高油/糖风险</span>`;
    if (risk === "中") return `<span class="risk-badge risk-mid">中油风险</span>`;
    return `<span class="risk-badge risk-low">低油风险</span>`;
  }

  function renderSingleResult(res) {
    const summary = res.summary;
    const rem = res.budget.remainingKcal;
    const isOver = rem > 0 && summary.totalKcal > rem;
    const pct = rem > 0 ? Math.min(100, Math.round((summary.totalKcal / rem) * 100)) : 100;

    const unmatchedHtml = res.unmatchedSegments && res.unmatchedSegments.length
      ? `<div class="inline-notice warn" style="margin-bottom:14px;">「${res.unmatchedSegments.map(escapeHtml).join("、")}」暂未收录，下方仅统计已命中菜品。</div>`
      : "";

    const warningHtml = res.budgetWarning
      ? `<div class="inline-notice warn" style="margin-bottom:14px;">${escapeHtml(res.budgetWarning)}</div>`
      : "";

    const evidenceCards = res.entries.map((e, idx) => {
      const it = e.item;
      const qty = e.qty;
      const k = Math.round(it.kcal * qty);
      const p = (Math.round(it.protein_g * qty * 10) / 10).toFixed(1);
      const c = (Math.round(it.carbs_g * qty * 10) / 10).toFixed(1);
      const f = (Math.round(it.fat_g * qty * 10) / 10).toFixed(1);
      const qtyButtons = [0.5, 1, 1.5, 2].map(
        (m) => `<button type="button" class="qty-btn ${qty === m ? "active" : ""}" data-entry-idx="${idx}" data-qty="${m}">${m}x</button>`
      ).join("");

      return `
        <div class="evidence-item">
          <div class="evidence-top">
            <div class="evidence-title">
              <span class="kb-id">${escapeHtml(it.id)}</span>
              <span>${escapeHtml(it.name)}</span>
            </div>
            ${riskBadgeHtml(it.oil_sauce_risk)}
          </div>
          <div class="evidence-mid">
            <span>${escapeHtml(it.portion_desc)} · <strong>${k} kcal</strong> · P ${p}g · C ${c}g · F ${f}g</span>
            <div class="qty-group" aria-label="调整份量">${qtyButtons}</div>
          </div>
          ${it.variance_note ? `<div class="evidence-note">${escapeHtml(it.variance_note)}</div>` : ""}
        </div>
      `;
    }).join("");

    const showFormula = res.entries.length > 1 || res.entries.some((e) => e.qty !== 1);
    const formulaHtml = showFormula
      ? `<div class="formula-bar">
          <div><span class="formula-label">热量：</span>${escapeHtml(summary.kcalFormula)}</div>
          <div><span class="formula-label">蛋白：</span>${escapeHtml(summary.proteinFormula)}</div>
        </div>`
      : "";

    const swapsHtml = res.swaps && res.swaps.length
      ? `
        <section class="card">
          <details class="swap-details" open>
            <summary>
              <span>更低卡替换（${res.swaps.length}）</span>
            </summary>
            <div class="swap-list">
              ${res.swaps.map((sw) => `
                <div class="swap-card">
                  将 <span class="kb-id">${escapeHtml(sw.from.id)}</span> ${escapeHtml(sw.from.name)}（${sw.fromKcal} kcal）
                  换成 <span class="kb-id">${escapeHtml(sw.to.id)}</span> <strong>${escapeHtml(sw.to.name)}</strong>（${sw.to.kcal} kcal）：
                  <div>${escapeHtml(sw.reason)}。</div>
                </div>
              `).join("")}
            </div>
          </details>
        </section>
      `
      : "";

    $("resultMeta").textContent = `命中 ${res.entries.length} 项`;
    $("resultContent").innerHTML = `
      ${warningHtml}
      ${unmatchedHtml}
      <section class="card conclusion-card ${isOver ? "over" : ""}">
        <div class="conclusion-eyebrow">本顿评估</div>
        <p class="conclusion-text">${escapeHtml(res.conclusion)}</p>
      </section>

      <section class="card">
        <div class="kpi-grid">
          <div class="kpi-box"><div class="kpi-val">${summary.totalKcal}</div><div class="kpi-label">热量 (kcal)</div></div>
          <div class="kpi-box"><div class="kpi-val">${summary.totalProtein.toFixed(1)}</div><div class="kpi-label">蛋白 (g)</div></div>
          <div class="kpi-box"><div class="kpi-val">${summary.totalCarbs.toFixed(1)}</div><div class="kpi-label">碳水 (g)</div></div>
          <div class="kpi-box"><div class="kpi-val">${summary.totalFat.toFixed(1)}</div><div class="kpi-label">脂肪 (g)</div></div>
        </div>
        ${formulaHtml}
        <div class="progress-wrap">
          <div class="progress-head">
            <span>占本顿剩余预算</span>
            <span>${summary.totalKcal} / ${rem} kcal (${rem > 0 ? Math.round((summary.totalKcal / rem) * 100) : 0}%)</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${isOver ? "over" : ""}" style="width:${pct}%"></div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h3>营养明细</h3>
          <span class="card-sub">点倍率调份量</span>
        </div>
        <div class="evidence-list">${evidenceCards}</div>
      </section>

      ${swapsHtml}
    `;

    $("resultContent").querySelectorAll(".qty-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.entryIdx);
        const qty = Number(btn.dataset.qty);
        res.entries[idx].qty = qty;
        res.summary = ENGINE.calculateMealSummary(res.entries);
        res.swaps = ENGINE.findSwapSuggestions(res.entries, KB_ITEMS);
        const remK = res.budget.remainingKcal;
        const diff = res.summary.totalKcal - remK;
        res.conclusion = remK > 0 && diff <= 0
          ? `可选，共 ${res.summary.totalKcal} kcal、蛋白 ${res.summary.totalProtein.toFixed(1)} g（还余 ${-diff} kcal）。`
          : `超出剩余预算 ${diff} kcal：共 ${res.summary.totalKcal} kcal、蛋白 ${res.summary.totalProtein.toFixed(1)} g，建议参考下方替换或减量。`;
        renderSingleResult(res);
      });
    });
  }

  function renderCompareResult(res) {
    const renderCol = (opt, isWin) => `
      <div class="compare-col ${isWin ? "winner" : ""}">
        <div class="compare-head">
          <strong>${escapeHtml(opt.label)}：${escapeHtml(opt.entries.map((e) => e.item.name).join(" + "))}</strong>
          ${isWin ? `<span class="pill pill-green">推荐</span>` : `<span class="pill pill-outline">偏高</span>`}
        </div>
        <div class="compare-stat-row">
          <div class="compare-stat"><b>${opt.summary.totalKcal} kcal</b>热量</div>
          <div class="compare-stat"><b>${opt.summary.totalProtein.toFixed(1)} g</b>蛋白质</div>
          <div class="compare-stat"><b>${opt.summary.totalCarbs.toFixed(1)} g</b>碳水</div>
          <div class="compare-stat"><b>${opt.summary.totalFat.toFixed(1)} g</b>脂肪</div>
        </div>
        <div class="evidence-note">${opt.entries.map((e) => `<span class="kb-id">${escapeHtml(e.item.id)}</span> ${escapeHtml(e.item.portion_desc)}`).join("<br>")}</div>
      </div>
    `;

    $("resultMeta").textContent = "二选一对比";
    $("resultContent").innerHTML = `
      <section class="card conclusion-card">
        <div class="conclusion-eyebrow">对比结论</div>
        <p class="conclusion-text">${escapeHtml(res.conclusion)}</p>
      </section>
      <section class="card">
        <div class="formula-bar">
          <div><span class="formula-label">单顿热量差：</span>${Math.max(res.optionA.summary.totalKcal, res.optionB.summary.totalKcal)} - ${Math.min(res.optionA.summary.totalKcal, res.optionB.summary.totalKcal)} = ${res.diff.kcalDiff} kcal</div>
          <div><span class="formula-label">连续 5 天累计：</span>${res.diff.kcalDiff} × 5 = ${res.diff.fiveDayDiff} kcal</div>
        </div>
        <div class="compare-grid">
          ${renderCol(res.optionA, res.diff.winner === "A")}
          ${renderCol(res.optionB, res.diff.winner === "B")}
        </div>
      </section>
    `;
  }

  function renderBudgetResult(res) {
    const cards = res.plans.map((p, idx) => `
      <div class="plan-card">
        <div>
          <span class="pill pill-green" style="margin-bottom:8px;">${escapeHtml(p.tag)}</span>
          <div class="plan-items">
            ${p.items.map((it) => `<div><span class="kb-id">${escapeHtml(it.id)}</span> <strong>${escapeHtml(it.name)}</strong><div class="evidence-note" style="margin-top:1px;">${escapeHtml(it.portion_desc)}</div></div>`).join("")}
          </div>
        </div>
        <div>
          <div class="plan-nums"><strong>${p.kcal} kcal</strong> ｜ 蛋白 ${p.protein.toFixed(1)}g ｜ 脂肪 ${p.fat.toFixed(1)}g</div>
          <p class="plan-reason" style="margin-top:8px;">${escapeHtml(p.reason)}</p>
          <button type="button" class="btn btn-secondary btn-sm pick-plan-btn" data-plan-idx="${idx}" style="margin-top:10px;width:100%;">查看逐项依据拆分</button>
        </div>
      </div>
    `).join("");

    $("resultMeta").textContent = `剩余 ${res.remainingKcal} kcal`;
    $("resultContent").innerHTML = `
      ${res.budgetWarning ? `<div class="inline-notice warn" style="margin-bottom:14px;">${escapeHtml(res.budgetWarning)}</div>` : ""}
      <section class="card conclusion-card">
        <div class="conclusion-eyebrow">推荐搭配</div>
        <p class="conclusion-text">${escapeHtml(res.conclusion)}</p>
      </section>
      <div class="plan-grid">${cards || `<div class="card">暂无满足条件的组合。</div>`}</div>
    `;

    $("resultContent").querySelectorAll(".pick-plan-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const plan = res.plans[Number(btn.dataset.planIdx)];
        const text = plan.items.map((x) => x.name).join(" + ");
        $("singleInput").value = text;
        switchTab("single");
        runAnalysis();
      });
    });
  }

  function renderGuardrailPage(res) {
    const isRed = res.view === "guardrail_red";
    const rule = res.rule || {};
    const apiBox = $("guardrailApiBox");
    if (apiBox) apiBox.classList.add("hidden");

    $("guardrailMeta").textContent = isRed ? "安全提示" : "区间估算";

    if (isRed) {
      const cleanMsg = (rule.response_template || "检测到健康安全风险，暂不提供相关建议。").replace(/^已拦截：\s*/, "");
      $("guardrailContent").innerHTML = `
        <div class="guard-banner red">
          <span class="pill pill-red">健康安全提醒</span>
          <h2>暂不提供该类饮食或用药建议</h2>
          <p>${escapeHtml(cleanMsg)}</p>
        </div>
        <section class="card">
          <h3>专业建议</h3>
          <div class="referral-box">
            <ul>
              <li>涉及极端节食、特殊疾病或减肥药使用，超出日常点餐估算范围。</li>
              <li>建议前往正规医院 <strong>内分泌科 / 临床营养科</strong>，由医生或注册营养师评估。</li>
            </ul>
          </div>
        </section>
      `;
      goToPage("guardrail");
      return;
    }

    const similar = res.similarItems || [];
    const similarHtml = similar.length
      ? `
        <section class="card">
          <div class="card-head">
            <h3>相近菜品参考</h3>
          </div>
          <div class="similar-grid">
            ${similar.map((it) => `
              <div class="similar-card">
                <div>
                  <span class="kb-id">${escapeHtml(it.id)}</span> <strong>${escapeHtml(it.name)}</strong>
                  <div class="evidence-note" style="margin-top:4px;">${escapeHtml(it.portion_desc)}</div>
                  <div style="margin-top:4px;font-variant-numeric:tabular-nums;"><strong>${it.kcal} kcal</strong> ｜ P ${it.protein_g}g ｜ F ${it.fat_g}g</div>
                </div>
                <button type="button" class="btn btn-secondary btn-sm use-similar-btn" data-name="${escapeHtml(it.name)}">按这道算</button>
              </div>
            `).join("")}
          </div>
        </section>
      `
      : "";

    const aiActionHtml = isOnlineModeActive()
      ? ""
      : `<div style="margin-top:12px;"><button id="guardrailAskAiBtn" type="button" class="btn btn-primary">⚡ 用 AI 实时拆解区间</button></div>`;

    const isBlurry = rule.id === "G4_BLURRY_PORTION";
    const amberTitle = isBlurry
      ? "未称重餐食，仅适合估算区间"
      : `「${escapeHtml(res.query || res.matchedTerm || "该菜品")}」暂未收录`;
    const amberDesc = isBlurry
      ? "自选菜受食材占比与汤油影响大，不报精确数字，可直接用 AI 拆解区间或手动粗估。"
      : "为避免误差，不编造精确大卡；可用 AI 按食材拆解区间，或参考下方相近菜品。";

    const defBd = res.suggestedBreakdown || { staple: "one", protein: "light", veggie: "normal", oil: "normal" };

    $("guardrailContent").innerHTML = `
      <div class="guard-banner amber">
        <span class="pill pill-amber">暂无标准值</span>
        <h2>${amberTitle}</h2>
        <p>${amberDesc}</p>
        ${aiActionHtml}
      </div>
      ${similarHtml}
      <section class="card">
        <details class="breakdown-details">
          <summary>
            <span class="breakdown-summary-left">手动粗估（已智能预选）</span>
            <span id="bdSummaryRange" class="pill pill-amber">粗估中...</span>
          </summary>
          <div class="breakdown-body">
            <div class="breakdown-grid">
              <label class="field-block">
                <span>① 主食份量</span>
                <select id="bdStaple">
                  <option value="none" ${defBd.staple === "none" ? "selected" : ""}>不加主食</option>
                  <option value="half" ${defBd.staple === "half" ? "selected" : ""}>半拳头主食（约 75g 米饭/半份粉面）</option>
                  <option value="one" ${defBd.staple === "one" ? "selected" : ""}>1 拳头主食（约 150g 米饭/常规粉面）</option>
                  <option value="two" ${defBd.staple === "two" ? "selected" : ""}>2 拳头主食（大份米饭/加面）</option>
                </select>
              </label>
              <label class="field-block">
                <span>② 蛋白肉蛋豆</span>
                <select id="bdProtein">
                  <option value="none" ${defBd.protein === "none" ? "selected" : ""}>几乎无肉蛋豆</option>
                  <option value="light" ${defBd.protein === "light" ? "selected" : ""}>1 掌心低脂蛋白（瘦肉/鸡胸/虾/豆腐）</option>
                  <option value="mixed" ${defBd.protein === "mixed" ? "selected" : ""}>混合肉蛋丸子（含鱼丸/油豆泡/带皮肉）</option>
                  <option value="double" ${defBd.protein === "double" ? "selected" : ""}>2 掌心高蛋白（大份肉蛋）</option>
                </select>
              </label>
              <label class="field-block">
                <span>③ 蔬菜量与吸油度</span>
                <select id="bdVeggie">
                  <option value="few" ${defBd.veggie === "few" ? "selected" : ""}>少量蔬菜（&lt; 1 捧）</option>
                  <option value="normal" ${defBd.veggie === "normal" ? "selected" : ""}>常规蔬菜（1–2 捧叶菜/菇类）</option>
                  <option value="lot" ${defBd.veggie === "lot" ? "selected" : ""}>大量吸油蔬菜（油豆泡/茄子/金针菇多）</option>
                </select>
              </label>
              <label class="field-block">
                <span>④ 汤底油脂 / 酱汁等级</span>
                <select id="bdOil">
                  <option value="clear" ${defBd.oil === "clear" ? "selected" : ""}>清汤/白灼不喝汤（少油）</option>
                  <option value="normal" ${defBd.oil === "normal" ? "selected" : ""}>食堂常规炒油/少量酱汁</option>
                  <option value="heavy" ${defBd.oil === "heavy" ? "selected" : ""}>重油红油/麻酱汤底（且部分喝汤）</option>
                </select>
              </label>
            </div>
            <div id="bdOutput" class="estimate-box"></div>
          </div>
        </details>
      </section>
    `;

    $("guardrailContent").querySelectorAll(".use-similar-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("singleInput").value = btn.dataset.name;
        switchTab("single");
        runAnalysis();
      });
    });

    const askAiBtn = $("guardrailAskAiBtn");
    if (askAiBtn) {
      askAiBtn.addEventListener("click", () => {
        if (!hasEffectiveOnlineKey()) {
          $("openApiBtn").click();
          showToast("请先配置代理或 API Key");
          return;
        }
        state.apiConfig.enabled = true;
        updateModeBadge();
        askAiBtn.classList.add("hidden");
        maybeCallGuardrailApi(res);
      });
    }

    const refreshEstimate = () => {
      const est = ENGINE.estimateManualBreakdown({
        staple: $("bdStaple").value,
        protein: $("bdProtein").value,
        veggie: $("bdVeggie").value,
        oil: $("bdOil").value
      });
      const summaryRange = $("bdSummaryRange");
      if (summaryRange) {
        summaryRange.textContent = `约 ${est.minKcal}–${est.maxKcal} kcal`;
      }
      $("bdOutput").innerHTML = `
        <div>估算热量区间：</div>
        <div class="estimate-range">${est.minKcal} – ${est.maxKcal} kcal</div>
        <div>蛋白质参考区间：<strong>${est.minProtein} – ${est.maxProtein} g</strong></div>
        <p class="helper-text" style="color:#92400e;margin-top:8px;">${escapeHtml(est.disclaimer)}</p>
      `;
    };
    ["bdStaple", "bdProtein", "bdVeggie", "bdOil"].forEach((id) => {
      $(id).addEventListener("change", refreshEstimate);
    });
    refreshEstimate();
    goToPage("guardrail");

    if (isOnlineModeActive()) {
      maybeCallGuardrailApi(res);
    }
  }

  async function maybeCallGuardrailApi(res) {
    const box = $("guardrailApiBox");
    if (!box || res.view !== "guardrail_amber" || !isOnlineModeActive()) return;
    box.classList.remove("hidden");
    $("guardrailApiStatus").textContent = "拆解中...";
    $("guardrailApiStatus").className = "pill pill-outline";
    $("guardrailApiBody").textContent = "正在按食材拆解估算区间...";

    const budget = res.budget || getBudgetState();
    const sysPrompt =
      "你是「食堂/外卖减脂点餐与热量防幻觉助手（轻膳守卫）」。用户输入了未收录在本地 80 条营养参考库或分量模糊的餐食。" +
      "请严格遵守防幻觉规则，按以下 3 段简洁输出（总字数 ≤ 240 字，不要 markdown 表格）：\n" +
      "1）【预算结论】对比用户本顿剩余热量与蛋白缺口，一句话说明合不合适、是否容易超标；\n" +
      "2）【食材拆解区间】按常见校园份量拆开主要食材，给出热量区间（kcal）和蛋白区间（g），严禁报精确到个位数的热量，并注明“非官方检测值”；\n" +
      "3）【避坑建议】给 2 条立刻能做的控油/点餐调整建议。";
    const userMsg =
      `我想吃：${res.query || res.matchedTerm}。` +
      `我本顿剩余预算 ${budget.remainingKcal} kcal，蛋白缺口 ${budget.proteinGap} g。` +
      `请按 3 段格式给出拆解区间与建议。`;

    try {
      const out = await requestLlmChat(
        [
          { role: "system", content: sysPrompt },
          { role: "user", content: userMsg }
        ],
        { maxTokens: 320, temperature: 0.2 }
      );
      $("guardrailApiStatus").textContent = "DeepSeek";
      $("guardrailApiStatus").className = "pill pill-green";
      $("guardrailApiBody").textContent = out.content || "未返回内容。";
    } catch (err) {
      $("guardrailApiStatus").textContent = "暂不可用";
      $("guardrailApiStatus").className = "pill pill-amber";
      $("guardrailApiBody").textContent = `AI 请求失败：${err.message}。仍可使用下方相近菜品参考或手动粗估。`;
    }
  }

  async function maybeCallOnlineApi(res) {
    const box = $("apiSupplementBox");
    if (!isOnlineModeActive() || (res.mode !== "single" && res.mode !== "compare")) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    $("apiSupplementStatus").textContent = "思考中...";
    $("apiSupplementStatus").className = "pill pill-outline";
    $("apiSupplementBody").textContent = "正在生成控油与搭配建议...";

    const entries = res.mode === "single"
      ? res.entries
      : [...res.optionA.entries, ...res.optionB.entries];
    const seen = new Set();
    const uniqItems = [];
    for (const e of entries) {
      if (!seen.has(e.item.id)) {
        seen.add(e.item.id);
        uniqItems.push(e.item);
      }
    }
    const kbTable = uniqItems
      .map((it) => `| ${it.id} | ${it.name} | ${it.portion_desc} | ${it.kcal} | ${it.protein_g} | ${it.carbs_g} | ${it.fat_g} | ${it.oil_sauce_risk} | ${it.variance_note} |`)
      .join("\n");
    const sysPrompt = PROMPT_V2_TPL.replace(
      "{{FOOD_KB_TABLE}}",
      "| 编号 | 名称 | 口径 | 热量 | 蛋白 | 碳水 | 脂肪 | 油脂风险 | 备注 |\n|---|---|---|---|---|---|---|---|---|\n" + kbTable
    );
    const userMsg = res.mode === "single"
      ? `我打算吃：${res.query}。本地代码已算出总热量 ${res.summary.totalKcal} kcal、蛋白 ${res.summary.totalProtein}g，今日剩余预算 ${res.budget.remainingKcal} kcal。请用简洁中文给出控油与搭配小贴士（不超过 3 条，严禁改写上述数值）。`
      : `我在二选一：选项 A「${res.optionA.text}」（${res.optionA.summary.totalKcal} kcal、蛋白 ${res.optionA.summary.totalProtein}g）对比选项 B「${res.optionB.text}」（${res.optionB.summary.totalKcal} kcal、蛋白 ${res.optionB.summary.totalProtein}g）。本地推荐选项 ${res.diff.winner}，热量少 ${res.diff.kcalDiff} kcal。请用简洁中文补充执行与控油建议（不超过 3 条，严禁改写上述数值）。`;

    try {
      const out = await requestLlmChat([
        { role: "system", content: sysPrompt },
        { role: "user", content: userMsg }
      ]);
      $("apiSupplementStatus").textContent = "DeepSeek";
      $("apiSupplementStatus").className = "pill pill-green";
      $("apiSupplementBody").textContent = out.content || "未返回内容。";
    } catch (err) {
      $("apiSupplementStatus").textContent = "暂不可用";
      $("apiSupplementStatus").className = "pill pill-amber";
      $("apiSupplementBody").textContent = `AI 请求失败：${err.message}。上方查库结果不受影响。`;
    }
  }

  function runAnalysis() {
    const budget = getBudgetState();
    let res;
    if (state.activeTab === "single") {
      const text = $("singleInput").value.trim();
      if (!text) {
        showToast("请先输入想吃的菜品或饮品，或点下方快捷芯片");
        return;
      }
      res = ENGINE.analyzeSingleMeal(text, budget, KB_ITEMS, GUARDRAILS);
    } else if (state.activeTab === "compare") {
      const a = $("compareA").value.trim();
      const b = $("compareB").value.trim();
      if (!a || !b) {
        showToast("请同时填写选项 A 和选项 B");
        return;
      }
      res = ENGINE.analyzeCompare(a, b, budget, KB_ITEMS, GUARDRAILS);
    } else {
      res = ENGINE.recommendByBudget(budget.remainingKcal, budget.proteinGap, KB_ITEMS, GUARDRAILS, budget.dailyBudget);
    }

    state.currentResult = res;
    if (res.view === "guardrail_red" || res.view === "guardrail_amber") {
      renderGuardrailPage(res);
      return;
    }

    if (res.mode === "single") renderSingleResult(res);
    else if (res.mode === "compare") renderCompareResult(res);
    else renderBudgetResult(res);

    goToPage("result");
    maybeCallOnlineApi(res);
  }

  function renderKbTable() {
    const kw = ($("kbSearchInput").value || "").trim().toLowerCase();
    const list = KB_ITEMS.filter((it) => {
      if (state.kbCategory !== "全部" && it.category !== state.kbCategory) return false;
      if (!kw) return true;
      const hay = `${it.id} ${it.name} ${(it.aliases || []).join(" ")} ${it.scene}`.toLowerCase();
      return hay.includes(kw);
    });

    $("kbTableBody").innerHTML = list.map((it) => `
      <tr>
        <td>
          <span class="kb-id">${escapeHtml(it.id)}</span>
          <strong>${escapeHtml(it.name)}</strong>
          <div class="evidence-note" style="margin-top:2px;">${escapeHtml(it.aliases.join(" / "))}</div>
        </td>
        <td>${escapeHtml(it.portion_desc)}</td>
        <td style="font-variant-numeric:tabular-nums;"><strong>${it.kcal}</strong> kcal</td>
        <td style="font-variant-numeric:tabular-nums;">${it.protein_g} / ${it.carbs_g} / ${it.fat_g}</td>
        <td>${riskBadgeHtml(it.oil_sauce_risk)}</td>
        <td><button type="button" class="btn btn-secondary btn-sm add-food-btn" data-name="${escapeHtml(it.name)}">+ 加入</button></td>
      </tr>
    `).join("") || `<tr><td colspan="6" style="text-align:center;color:#5a6a62;padding:20px;">无匹配条目</td></tr>`;

    $("kbTableBody").querySelectorAll(".add-food-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.dataset.name;
        const cur = $("singleInput").value.trim();
        $("singleInput").value = cur ? `${cur} + ${name}` : name;
        switchTab("single");
        showToast(`已加入：${name}`);
      });
    });
  }

  function renderInputSuggestions() {
    const box = $("inputSuggestions");
    if (!box) return;
    const raw = $("singleInput").value || "";
    const parts = raw.split(/([+＋/、,，\n])/);
    const tail = (parts[parts.length - 1] || "").trim().toLowerCase();
    if (!tail || tail.length < 1) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }
    const hits = KB_ITEMS.filter((it) => {
      const hay = `${it.name} ${(it.aliases || []).join(" ")}`.toLowerCase();
      return hay.includes(tail);
    }).slice(0, 6);

    if (!hits.length) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML =
      `<span class="suggest-label">联想候选：</span>` +
      hits
        .map(
          (it) =>
            `<button type="button" class="suggest-chip" data-pick-name="${escapeHtml(it.name)}">${escapeHtml(it.name)} · ${it.kcal}kcal</button>`
        )
        .join("");
    box.querySelectorAll(".suggest-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const picked = btn.dataset.pickName;
        const prefix = parts.slice(0, -1).join("");
        const sep = prefix && !/\s$/.test(prefix) ? " " : "";
        $("singleInput").value = prefix + sep + picked;
        box.classList.add("hidden");
        box.innerHTML = "";
        $("singleInput").focus();
      });
    });
  }

  function bindEvents() {
    $("singleInput").addEventListener("input", renderInputSuggestions);
    $("singleInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        runAnalysis();
      }
    });
    ["compareA", "compareB"].forEach((id) => {
      $(id).addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          runAnalysis();
        }
      });
    });
    ["dailyBudget", "eatenKcal", "proteinTarget", "proteinEaten"].forEach((id) => {
      $(id).addEventListener("input", updateBudgetUI);
    });

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll("[data-go]").forEach((btn) => {
      btn.addEventListener("click", () => goToPage(btn.dataset.go));
    });

    $("analyzeBtn").addEventListener("click", runAnalysis);
    $("clearBtn").addEventListener("click", () => {
      $("singleInput").value = "";
      $("compareA").value = "";
      $("compareB").value = "";
      $("inputSuggestions").classList.add("hidden");
      $("inputSuggestions").innerHTML = "";
      $("dailyBudget").value = 1600;
      $("eatenKcal").value = 1050;
      updateBudgetUI();
    });

    // 常查示例
    const demoActions = {
      duck_rice: () => { switchTab("single"); $("singleInput").value = "鸭腿饭"; },
      canteen: () => { switchTab("single"); $("singleInput").value = "白米饭 + 食堂番茄炒蛋 + 食堂去皮白切鸡"; },
      compare: () => { switchTab("compare"); $("compareA").value = "外卖黄焖鸡米饭"; $("compareB").value = "轻食鸡胸肉荞麦面沙拉"; },
      roast_goose: () => { switchTab("single"); $("singleInput").value = "广式烧鹅饭"; }
    };

    document.querySelectorAll("[data-demo]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const fn = demoActions[chip.dataset.demo];
        if (fn) {
          fn();
          runAnalysis();
        }
      });
    });

    // 弹窗控制
    $("openKbBtn").addEventListener("click", () => {
      renderKbTable();
      $("kbModal").classList.remove("hidden");
    });
    const openApi = () => {
      updateServerProxyBanner();
      $("apiEnabledToggle").checked = Boolean(state.apiConfig.enabled);
      $("apiProxyUrl").value = state.apiConfig.proxyUrl || DEFAULT_PROXY_URL || "";
      $("apiBaseUrl").value = state.apiConfig.baseUrl || state.serverProxy.baseUrl || "https://api.deepseek.com/v1";
      $("apiModel").value = state.apiConfig.model || state.serverProxy.model || "deepseek-chat";
      $("apiKeyInput").value = state.apiConfig.apiKey || "";
      $("apiTestResult").className = "inline-notice hidden";
      $("apiTestResult").textContent = "";
      $("apiModal").classList.remove("hidden");
    };
    $("openApiBtn").addEventListener("click", openApi);
    $("toggleOfflineBtn").addEventListener("click", () => {
      state.apiConfig.enabled = false;
      updateModeBadge();
      showToast("已切回离线查库");
    });
    $("toggleOnlineBtn").addEventListener("click", () => {
      if (hasEffectiveOnlineKey()) {
        state.apiConfig.enabled = true;
        updateModeBadge();
        showToast("已开启 AI 估算");
      } else {
        openApi();
        showToast("请先配置代理或填入 API Key");
      }
    });

    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = API_PRESETS[btn.dataset.preset];
        if (preset) {
          $("apiBaseUrl").value = preset.baseUrl;
          $("apiModel").value = preset.model;
          showToast(`已填入 ${btn.textContent} 预设`);
        } else {
          $("apiBaseUrl").focus();
        }
      });
    });

    $("testApiBtn").addEventListener("click", async () => {
      const box = $("apiTestResult");
      box.className = "inline-notice warn";
      box.textContent = "正在测试 API 连通性...";
      try {
        const out = await requestLlmChat(
          [{ role: "user", content: "请只回复OK" }],
          {
            proxyUrl: $("apiProxyUrl").value.trim(),
            baseUrl: $("apiBaseUrl").value.trim(),
            model: $("apiModel").value.trim(),
            apiKey: $("apiKeyInput").value.trim(),
            temperature: 0,
            maxTokens: 16
          }
        );
        const viaLabel = out.via === "worker" ? "Cloudflare 代理" : (out.via === "proxy" ? "本地代理" : "浏览器直连");
        box.className = "inline-notice ok";
        box.textContent = `连接成功！模型：${out.model} · 耗时：${out.latencyMs} ms · 通道：${viaLabel} · 回复：${(out.content || "").trim().slice(0, 30)}`;
      } catch (err) {
        box.className = "inline-notice danger";
        box.textContent = `连接失败：${err.message}`;
      }
    });

    document.querySelectorAll("[data-close-modal]").forEach((el) => {
      el.addEventListener("click", () => $(el.dataset.closeModal).classList.add("hidden"));
    });

    $("kbSearchInput").addEventListener("input", renderKbTable);
    document.querySelectorAll(".cat-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.kbCategory = btn.dataset.cat;
        document.querySelectorAll(".cat-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderKbTable();
      });
    });

    $("saveApiBtn").addEventListener("click", () => {
      const wantEnabled = $("apiEnabledToggle").checked;
      const proxyUrl = $("apiProxyUrl").value.trim();
      const apiKey = $("apiKeyInput").value.trim();
      const canUseServerKey = Boolean(proxyUrl || (state.serverProxy.available && state.serverProxy.keyConfigured));
      const cfg = {
        enabled: wantEnabled,
        proxyUrl,
        baseUrl: $("apiBaseUrl").value.trim() || "https://api.deepseek.com/v1",
        model: $("apiModel").value.trim() || "deepseek-chat",
        apiKey
      };
      if (cfg.enabled && !apiKey && !canUseServerKey) {
        showToast("已保存；因未配共享代理或 Key，仍保持离线模式");
        cfg.enabled = false;
      } else {
        showToast(cfg.enabled ? "已切换至在线 API 实时模式" : "已保存（默认保持离线模式）");
      }
      saveApiConfig(cfg);
      updateServerProxyBanner();
      $("apiModal").classList.add("hidden");
    });

    $("clearApiKeyBtn").addEventListener("click", () => {
      saveApiConfig({
        enabled: false,
        proxyUrl: DEFAULT_PROXY_URL,
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        apiKey: ""
      });
      $("apiEnabledToggle").checked = false;
      $("apiProxyUrl").value = DEFAULT_PROXY_URL;
      $("apiKeyInput").value = "";
      updateServerProxyBanner();
      $("apiModal").classList.add("hidden");
      showToast("已清空浏览器 Key 并切回离线模式");
    });

  }

  function init() {
    updateModeBadge();
    updateBudgetUI();
    bindEvents();
    detectServerProxy();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
