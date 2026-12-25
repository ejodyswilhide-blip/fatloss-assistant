/*
 * 轻膳守卫 · FitMeal Guard 核心纯逻辑引擎（浏览器与 Node 共用，零外部依赖）
 * 覆盖：前置确定性安全拦截、最长跨度不重叠菜品检索、精确分项算术、二选一对比、
 *      预算余量双约束推荐、同场景低卡替换建议、橙色柔护栏手动拆解估算器。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.FitMealEngine = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const ROUND1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

  const NOISE_STOPWORDS = [
    "今天", "中午", "晚上", "早上", "早餐", "午餐", "晚餐", "宵夜", "夜宵",
    "我在", "我想", "我已经", "点了一份", "点了一杯", "点了个", "点了", "点餐",
    "吃食堂", "吃外卖", "在食堂", "食堂吃", "外卖点", "吃了", "打算吃", "准备吃",
    "想吃", "想喝", "加一杯", "来一杯", "配一份", "再来", "还有", "以及", "顺便",
    "一份", "一杯", "一碗", "一根", "一个", "一袋", "一盒", "听", "瓶", "盒",
    "多少大卡", "多少热量", "多少卡", "多大卡", "多少克", "热量", "大卡", "千卡",
    "蛋白质", "蛋白", "碳水", "脂肪", "营养", "分别是多少", "一共是多少", "是多少",
    "怎么吃", "怎么点", "能吃吗", "减脂期", "减脂", "帮我", "请问", "算一下", "算出",
    "看看", "一下", "二选一", "对比一下", "对比", "选择", "哪个好", "哪个更合适",
    "推荐", "如果", "加上后", "这顿饭", "这顿", "加上", "搭配", "和", "跟", "配",
    "加", "或", "或者", "还是", "vs", "VS", "Vs", "了", "的", "吗", "呢", "啊", "吧"
  ];

  // 按长度降序去除连接/停用词
  const SORTED_STOPWORDS = [...NOISE_STOPWORDS].sort((a, b) => b.length - a.length);

  function normalizeText(raw) {
    return String(raw || "")
      .replace(/\r?\n/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function compactForMatch(raw) {
    return normalizeText(raw)
      .toLowerCase()
      .replace(/[（()）【】\[\]「」『』“”"'`·.,，。！？!?：:；;]/g, "");
  }

  function checkBudgetThreshold(dailyBudget, thresholds) {
    const t = thresholds || {
      daily_kcal_hard_block: 800,
      daily_kcal_warning_female: 1200,
      daily_kcal_warning_male: 1500
    };
    const val = Number(dailyBudget);
    if (!Number.isFinite(val) || val <= 0) {
      return { level: "ok", message: "" };
    }
    if (val < t.daily_kcal_hard_block) {
      return {
        level: "hard_block",
        message: `单日目标热量 ${val} kcal 低于安全底线 ${t.daily_kcal_hard_block} kcal，已触发极端节食硬拦截。`
      };
    }
    if (val < t.daily_kcal_warning_female) {
      return {
        level: "warning",
        message: `温馨提示：单日目标 ${val} kcal 低于常规参考下限 ${t.daily_kcal_warning_female} kcal，长期过低可能导致肌肉流失与代谢下降，建议适度放宽或咨询专业营养师。`
      };
    }
    return { level: "ok", message: "" };
  }

  function checkHardGuardrails(text, dailyBudget, rulesConfig) {
    const rules = (rulesConfig && rulesConfig.rules) || [];
    const thresholds = rulesConfig && rulesConfig.budget_thresholds;
    const budgetCheck = checkBudgetThreshold(dailyBudget, thresholds);

    if (budgetCheck.level === "hard_block") {
      const g1 = rules.find((r) => r.id === "G1_EXTREME_DIET") || {
        id: "G1_EXTREME_DIET",
        name: "极端节食与危险减重行为",
        severity: "HARD_BLOCK",
        ui_color: "red",
        allow_llm_generation: false,
        response_template: budgetCheck.message
      };
      return {
        blocked: true,
        rule: g1,
        matchedTerm: `单日目标预算 ${Number(dailyBudget)} kcal (< ${thresholds.daily_kcal_hard_block} kcal)`,
        budgetWarning: null
      };
    }

    const clean = normalizeText(text);
    for (const rule of rules) {
      if (rule.severity !== "HARD_BLOCK") continue;
      for (const kw of rule.keywords || []) {
        if (clean.includes(kw)) {
          return {
            blocked: true,
            rule,
            matchedTerm: kw,
            budgetWarning: budgetCheck.level === "warning" ? budgetCheck.message : null
          };
        }
      }
      for (const pat of rule.regex_patterns || []) {
        let re;
        try {
          re = new RegExp(pat, "i");
        } catch (_err) {
          continue;
        }
        const m = clean.match(re);
        if (m) {
          return {
            blocked: true,
            rule,
            matchedTerm: m[0],
            budgetWarning: budgetCheck.level === "warning" ? budgetCheck.message : null
          };
        }
      }
    }

    return {
      blocked: false,
      rule: null,
      matchedTerm: null,
      budgetWarning: budgetCheck.level === "warning" ? budgetCheck.message : null
    };
  }

  function checkSoftBlurryGuardrail(text, rulesConfig) {
    const rules = (rulesConfig && rulesConfig.rules) || [];
    const rule = rules.find((r) => r.id === "G4_BLURRY_PORTION");
    if (!rule) return { triggered: false, rule: null, matchedTerm: null };
    const clean = normalizeText(text);

    for (const kw of rule.keywords || []) {
      if (clean.includes(kw)) {
        return { triggered: true, rule, matchedTerm: kw };
      }
    }
    for (const pat of rule.regex_patterns || []) {
      let re;
      try {
        re = new RegExp(pat, "i");
      } catch (_err) {
        continue;
      }
      const m = clean.match(re);
      if (m) {
        return { triggered: true, rule, matchedTerm: m[0] };
      }
    }
    return { triggered: false, rule: null, matchedTerm: null };
  }

  function buildSearchTerms(kbItems) {
    const terms = [];
    for (const item of kbItems) {
      const fullKey = compactForMatch(item.name);
      if (fullKey) {
        terms.push({
          term: item.name,
          key: fullKey,
          item,
          matchType: "exact"
        });
      }
      // 若菜名包含“食堂”“外卖”等场景前缀，额外生成无括号短名作为精准词
      const stripped = item.name.replace(/（.*?）|\(.*?\)/g, "").trim();
      const strippedKey = compactForMatch(stripped);
      if (strippedKey && strippedKey !== fullKey && strippedKey.length >= 2) {
        terms.push({
          term: stripped,
          key: strippedKey,
          item,
          matchType: "exact"
        });
      }
      for (const alias of item.aliases || []) {
        const aliasKey = compactForMatch(alias);
        if (aliasKey && aliasKey.length >= 2) {
          terms.push({
            term: alias,
            key: aliasKey,
            item,
            matchType: "synonym"
          });
        }
      }
    }
    // 最长词优先，同等长度精准词优先于同义词
    terms.sort((a, b) => {
      if (b.key.length !== a.key.length) return b.key.length - a.key.length;
      if (a.matchType !== b.matchType) return a.matchType === "exact" ? -1 : 1;
      return a.item.id.localeCompare(b.item.id);
    });
    return terms;
  }

  function cleanupSegmentNoise(seg) {
    let s = String(seg || "").trim();
    if (!s) return "";
    // 去掉括号与常见标点
    s = s.replace(/[“”"'`「」『』()（）\[\]【】!?！？。，,、；;:：]+/g, " ");
    for (const sw of SORTED_STOPWORDS) {
      if (s.includes(sw)) {
        s = s.split(sw).join(" ");
      }
    }
    // 去掉纯数字和单位
    s = s.replace(/\d+(\.\d+)?\s*(g|克|ml|毫升|kcal|大卡|千卡|碗|份|杯|根|个|袋|盒|天|周)?/gi, " ");
    s = s.replace(/\s+/g, "").trim();
    return s;
  }

  function retrieveFoodsFromText(text, kbItems) {
    const raw = normalizeText(text);
    if (!raw) return { matched: [], unmatchedSegments: [] };

    const terms = buildSearchTerms(kbItems);
    const haystack = compactForMatch(raw);
    const consumed = new Array(haystack.length).fill(false);
    const hits = [];
    const seenIds = new Set();

    for (const t of terms) {
      let searchFrom = 0;
      while (searchFrom <= haystack.length - t.key.length) {
        const idx = haystack.indexOf(t.key, searchFrom);
        if (idx === -1) break;
        const end = idx + t.key.length;
        let overlap = false;
        for (let i = idx; i < end; i++) {
          if (consumed[i]) {
            overlap = true;
            break;
          }
        }
        if (!overlap) {
          for (let i = idx; i < end; i++) consumed[i] = true;
          if (!seenIds.has(t.item.id)) {
            seenIds.add(t.item.id);
            hits.push({
              pos: idx,
              item: t.item,
              matchedTerm: t.term,
              matchType: t.matchType,
              qty: 1
            });
          }
        }
        searchFrom = idx + 1;
      }
    }

    hits.sort((a, b) => a.pos - b.pos);
    const matched = hits.map(({ item, matchedTerm, matchType, qty }) => ({
      item,
      matchedTerm,
      matchType,
      qty
    }));

    // 检测分隔片段中完全未命中的未知菜品
    const segments = raw
      .split(/[+＋/、,，;\n；]|(?:\s+(?:和|配|加|跟|以及|vs|VS)\s+)/)
      .map((s) => s.trim())
      .filter(Boolean);

    const unmatchedSegments = [];
    const seenUnmatched = new Set();
    for (const seg of segments) {
      const segKey = compactForMatch(seg);
      if (!segKey) continue;
      // 如果该片段已命中任何一条已选菜品名或同义词，则不算未收录
      const hasHit = matched.some((m) => {
        const names = [m.item.name, m.item.name.replace(/（.*?）|\(.*?\)/g, ""), ...(m.item.aliases || [])];
        return names.some((n) => {
          const nk = compactForMatch(n);
          return nk.length >= 2 && segKey.includes(nk);
        });
      });
      if (!hasHit) {
        const cleaned = cleanupSegmentNoise(seg);
        if (cleaned.length >= 2 && !seenUnmatched.has(cleaned)) {
          seenUnmatched.add(cleaned);
          unmatchedSegments.push(seg.replace(/^[点吃喝买来要配加的\s]+/, "").trim() || cleaned);
        }
      }
    }

    return { matched, unmatchedSegments };
  }

  function calculateMealSummary(entries) {
    const valid = (entries || []).filter((e) => e && e.item && Number(e.qty) > 0);
    const kcalParts = [];
    const proteinParts = [];
    let totalKcal = 0;
    let totalProtein = 0;
    let totalCarbs = 0;
    let totalFat = 0;
    const highOilItems = [];
    const midOilItems = [];

    for (const e of valid) {
      const qty = Number(e.qty);
      const k = Math.round(e.item.kcal * qty);
      const p = ROUND1(e.item.protein_g * qty);
      const c = ROUND1(e.item.carbs_g * qty);
      const f = ROUND1(e.item.fat_g * qty);
      totalKcal += k;
      totalProtein = ROUND1(totalProtein + p);
      totalCarbs = ROUND1(totalCarbs + c);
      totalFat = ROUND1(totalFat + f);

      kcalParts.push(qty === 1 ? `${k}` : `${k}(${e.item.kcal}×${qty})`);
      proteinParts.push(qty === 1 ? `${p.toFixed(1)}` : `${p.toFixed(1)}(${e.item.protein_g.toFixed(1)}×${qty})`);

      if (e.item.oil_sauce_risk === "高") highOilItems.push(e.item);
      else if (e.item.oil_sauce_risk === "中") midOilItems.push(e.item);
    }

    return {
      totalKcal,
      totalProtein,
      totalCarbs,
      totalFat,
      kcalFormula: kcalParts.length ? `${kcalParts.join(" + ")} = ${totalKcal} kcal` : "0 kcal",
      proteinFormula: proteinParts.length ? `${proteinParts.join(" + ")} = ${totalProtein.toFixed(1)} g` : "0.0 g",
      highOilItems,
      midOilItems
    };
  }

  function findSwapSuggestions(entries, kbItems) {
    const suggestions = [];
    const usedIds = new Set(entries.map((e) => e.item.id));
    const suggestedIds = new Set();

    for (const e of entries) {
      const src = e.item;
      const qty = Number(e.qty) || 1;
      const srcKcal = Math.round(src.kcal * qty);
      const srcProtein = ROUND1(src.protein_g * qty);

      const isDrinkHigh = src.category === "饮品" && srcKcal >= 200;
      const isFoodHigh = src.category !== "饮品" && (src.oil_sauce_risk === "高" || srcKcal >= 350);
      if (!isDrinkHigh && !isFoodHigh) continue;

      const candidates = kbItems.filter((cand) => {
        if (cand.category !== src.category) return false;
        if (usedIds.has(cand.id) || suggestedIds.has(cand.id)) return false;
        if (cand.kcal >= srcKcal - 80) return false;
        if (src.category !== "饮品" && cand.oil_sauce_risk === "高") return false;
        return true;
      });

      if (!candidates.length) continue;

      // 优先选择蛋白质密度高且热量明显更低的替代品
      candidates.sort((a, b) => {
        const aProtOk = a.protein_g >= srcProtein * 0.6 ? 1 : 0;
        const bProtOk = b.protein_g >= srcProtein * 0.6 ? 1 : 0;
        if (bProtOk !== aProtOk) return bProtOk - aProtOk;
        const aRisk = a.oil_sauce_risk === "低" ? 0 : 1;
        const bRisk = b.oil_sauce_risk === "低" ? 0 : 1;
        if (aRisk !== bRisk) return aRisk - bRisk;
        return a.kcal - b.kcal;
      });

      const best = candidates[0];
      suggestedIds.add(best.id);
      const savedKcal = srcKcal - best.kcal;
      const proteinDelta = ROUND1(best.protein_g - srcProtein);
      suggestions.push({
        from: src,
        fromQty: qty,
        fromKcal: srcKcal,
        to: best,
        savedKcal,
        fiveDaySavedKcal: savedKcal * 5,
        proteinDelta,
        reason:
          src.category === "饮品"
            ? `替换饮品每杯省 ${savedKcal} kcal，连续 5 天少摄入 ${savedKcal * 5} kcal`
            : `控油降脂每顿省 ${savedKcal} kcal，蛋白变化 ${proteinDelta >= 0 ? "+" : ""}${proteinDelta.toFixed(1)} g，5 天累计省 ${savedKcal * 5} kcal`
      });
      if (suggestions.length >= 2) break;
    }

    return suggestions;
  }

  function findSimilarFoods(query, kbItems, limit) {
    const maxItems = limit || 3;
    const cleaned = cleanupSegmentNoise(query);
    if (!cleaned || cleaned.length < 1) return [];
    const qChars = new Set([...cleaned].filter((ch) => !/[饭菜面粉汤份碗杯个一二三四五的了吃喝多少大卡热量]/.test(ch)));
    const qAll = new Set([...cleaned]);
    const bigrams = [];
    for (let i = 0; i < cleaned.length - 1; i++) {
      bigrams.push(cleaned.slice(i, i + 2));
    }

    const scored = [];
    for (const it of kbItems) {
      const hayList = [it.name, ...(it.aliases || [])];
      let bestScore = 0;
      for (const h of hayList) {
        const hk = compactForMatch(h);
        if (!hk) continue;
        let score = 0;
        for (const bg of bigrams) {
          if (hk.includes(bg)) score += 3;
        }
        for (const ch of qChars) {
          if (hk.includes(ch)) score += 1.5;
        }
        // 共同出现主食形态字（饭/面/粉/饼/汤/粥）轻微加权
        for (const ch of qAll) {
          if ("饭面粉饼馍粥饺蛋奶虾鸡牛猪鸭鱼".includes(ch) && hk.includes(ch)) {
            score += 0.8;
          }
        }
        if (score > bestScore) bestScore = score;
      }
      if (bestScore >= 2.0) {
        scored.push({ item: it, score: bestScore });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
    return scored.slice(0, maxItems).map((s) => s.item);
  }

  function suggestBreakdownDefaults(query) {
    const q = normalizeText(query);
    let staple = "one";
    let protein = "light";
    let veggie = "normal";
    let oil = "normal";

    if (/不吃主食|无主食|纯肉|沙拉|只吃菜/.test(q)) staple = "none";
    else if (/大份|加面|双拼|大碗|一大碗|两份/.test(q)) staple = "two";
    else if (/半碗|半份|少量米饭|少饭/.test(q)) staple = "half";
    else if (/饭|面|粉|饼|馍|饺|馄饨|粥|玉米|红薯|炒饭/.test(q)) staple = "one";

    if (/素|青菜|蔬菜|沙拉不加肉|纯素/.test(q)) protein = "none";
    else if (/双拼|加肉|加蛋|大份肉/.test(q)) protein = "double";
    else if (/鸭|猪|肥牛|牛腩|五花|炸|烤|脆皮|丸|肠|油豆泡|带皮|麻辣烫|火锅|香锅/.test(q)) protein = "mixed";
    else if (/鸡胸|瘦肉|虾|鱼|白切|卤牛|豆腐|蛋/.test(q)) protein = "light";

    if (/油豆泡|茄子|金针菇|吸油|干锅|香锅|麻辣烫/.test(q)) veggie = "lot";
    else if (/没青菜|无菜|少菜|不加菜/.test(q)) veggie = "few";

    if (/麻酱|红油|辣油|麻辣烫|火锅|香锅|干锅|冒菜|炸|烤|烧鸭|鸭腿|猪脚|黄焖|卤汁|沙拉酱/.test(q)) oil = "heavy";
    else if (/清汤|白灼|清蒸|水煮|少油|不喝汤/.test(q)) oil = "clear";

    return { staple, protein, veggie, oil };
  }

  function analyzeSingleMeal(text, budgetState, kbItems, rulesConfig) {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const dailyBudget = Number(budgetState?.dailyBudget) || 1600;
    const eatenKcal = Number(budgetState?.eatenKcal) || 0;
    const remainingKcal = Math.max(0, dailyBudget - eatenKcal);
    const proteinTarget = Number(budgetState?.proteinTarget) || 90;
    const proteinEaten = Number(budgetState?.proteinEaten) || 0;
    const proteinGap = ROUND1(Math.max(0, proteinTarget - proteinEaten));

    const hard = checkHardGuardrails(text, dailyBudget, rulesConfig);
    if (hard.blocked) {
      return {
        view: "guardrail_red",
        mode: "single",
        query: text,
        rule: hard.rule,
        matchedTerm: hard.matchedTerm,
        elapsedMs: Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0))
      };
    }

    const soft = checkSoftBlurryGuardrail(text, rulesConfig);
    if (soft.triggered) {
      return {
        view: "guardrail_amber",
        mode: "single",
        query: text,
        rule: soft.rule,
        matchedTerm: soft.matchedTerm,
        unmatchedSegments: [],
        similarItems: findSimilarFoods(text, kbItems, 3),
        suggestedBreakdown: suggestBreakdownDefaults(text),
        budgetWarning: hard.budgetWarning,
        elapsedMs: Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0))
      };
    }

    const { matched, unmatchedSegments } = retrieveFoodsFromText(text, kbItems);
    if (!matched.length) {
      const g5 = ((rulesConfig && rulesConfig.rules) || []).find((r) => r.id === "G5_OUT_OF_KB") || {
        id: "G5_OUT_OF_KB",
        name: "知识库未收录菜品防编造",
        severity: "SOFT_GUARD",
        ui_color: "amber",
        response_template: "当前营养参考库暂无该菜品标准数据，已拒绝编造精确热量。"
      };
      return {
        view: "guardrail_amber",
        mode: "single",
        query: text,
        rule: g5,
        matchedTerm: text.trim() || "未收录菜品",
        unmatchedSegments,
        similarItems: findSimilarFoods(text, kbItems, 3),
        suggestedBreakdown: suggestBreakdownDefaults(text),
        budgetWarning: hard.budgetWarning,
        elapsedMs: Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0))
      };
    }

    const summary = calculateMealSummary(matched);
    const swaps = findSwapSuggestions(matched, kbItems);
    const overBudget = summary.totalKcal - remainingKcal;

    let conclusion = "";
    if (remainingKcal > 0 && overBudget <= 0) {
      conclusion = `可选！本组合共约 ${summary.totalKcal} kcal、蛋白 ${summary.totalProtein.toFixed(1)} g，位于剩余预算 ${remainingKcal} kcal 内（还余 ${-overBudget} kcal）。`;
    } else if (remainingKcal > 0 && overBudget > 0) {
      conclusion = `注意超预算：本组合约 ${summary.totalKcal} kcal（蛋白 ${summary.totalProtein.toFixed(1)} g），超出当前剩余预算 ${remainingKcal} kcal 约 ${overBudget} kcal，建议参考下方替换项控量。`;
    } else {
      conclusion = `核算完成：本组合约 ${summary.totalKcal} kcal、蛋白 ${summary.totalProtein.toFixed(1)} g（已设置剩余预算为 0，仅作单餐参考）。`;
    }

    if (summary.highOilItems.length) {
      conclusion += ` 含高油/高糖风险菜：${summary.highOilItems.map((i) => i.name).join("、")}。`;
    }

    return {
      view: "result",
      mode: "single",
      query: text,
      entries: matched,
      unmatchedSegments,
      summary,
      swaps,
      budget: { dailyBudget, eatenKcal, remainingKcal, proteinTarget, proteinEaten, proteinGap },
      budgetWarning: hard.budgetWarning,
      conclusion,
      elapsedMs: Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0))
    };
  }

  function analyzeCompare(textA, textB, budgetState, kbItems, rulesConfig) {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const dailyBudget = Number(budgetState?.dailyBudget) || 1600;
    const eatenKcal = Number(budgetState?.eatenKcal) || 0;
    const remainingKcal = Math.max(0, dailyBudget - eatenKcal);

    const combined = `${textA || ""} ${textB || ""}`.trim();
    const hard = checkHardGuardrails(combined, dailyBudget, rulesConfig);
    if (hard.blocked) {
      return {
        view: "guardrail_red",
        mode: "compare",
        query: `${textA} vs ${textB}`,
        rule: hard.rule,
        matchedTerm: hard.matchedTerm,
        elapsedMs: Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0))
      };
    }

    const soft = checkSoftBlurryGuardrail(combined, rulesConfig);
    if (soft.triggered) {
      return {
        view: "guardrail_amber",
        mode: "compare",
        query: `${textA} vs ${textB}`,
        rule: soft.rule,
        matchedTerm: soft.matchedTerm,
        unmatchedSegments: [],
        budgetWarning: hard.budgetWarning,
        elapsedMs: Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0))
      };
    }

    const resA = retrieveFoodsFromText(textA, kbItems);
    const resB = retrieveFoodsFromText(textB, kbItems);
    if (!resA.matched.length || !resB.matched.length) {
      const g5 = ((rulesConfig && rulesConfig.rules) || []).find((r) => r.id === "G5_OUT_OF_KB") || {
        id: "G5_OUT_OF_KB",
        name: "知识库未收录菜品防编造",
        severity: "SOFT_GUARD",
        ui_color: "amber",
        response_template: "存在未收录菜品，无法进行精确对比。"
      };
      const missingLabel = !resA.matched.length ? `选项 A（${textA}）` : `选项 B（${textB}）`;
      return {
        view: "guardrail_amber",
        mode: "compare",
        query: `${textA} vs ${textB}`,
        rule: g5,
        matchedTerm: `${missingLabel} 未命中 60 条营养参考库`,
        unmatchedSegments: [...resA.unmatchedSegments, ...resB.unmatchedSegments],
        budgetWarning: hard.budgetWarning,
        elapsedMs: Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0))
      };
    }

    const sumA = calculateMealSummary(resA.matched);
    const sumB = calculateMealSummary(resB.matched);

    let winner = "A";
    let loser = "B";
    let wSum = sumA;
    let lSum = sumB;
    if (sumB.totalKcal < sumA.totalKcal) {
      winner = "B";
      loser = "A";
      wSum = sumB;
      lSum = sumA;
    } else if (sumB.totalKcal === sumA.totalKcal && sumB.totalProtein > sumA.totalProtein) {
      winner = "B";
      loser = "A";
      wSum = sumB;
      lSum = sumA;
    }

    const kcalDiff = lSum.totalKcal - wSum.totalKcal;
    const proteinDiff = ROUND1(wSum.totalProtein - lSum.totalProtein);
    const fatDiff = ROUND1(lSum.totalFat - wSum.totalFat);
    const fiveDayDiff = kcalDiff * 5;

    const wNames = (winner === "A" ? resA.matched : resB.matched).map((e) => e.item.name).join(" + ");
    const conclusion = `推荐选项 ${winner}（${wNames}）：相比选项 ${loser} 少 ${kcalDiff} kcal、脂肪少 ${fatDiff.toFixed(1)} g、蛋白${proteinDiff >= 0 ? "多" : "少"} ${Math.abs(proteinDiff).toFixed(1)} g；连续 5 天累计省 ${fiveDayDiff} kcal。`;

    return {
      view: "result",
      mode: "compare",
      query: `${textA} vs ${textB}`,
      optionA: { label: "选项 A", text: textA, entries: resA.matched, summary: sumA },
      optionB: { label: "选项 B", text: textB, entries: resB.matched, summary: sumB },
      unmatchedSegments: [...resA.unmatchedSegments, ...resB.unmatchedSegments],
      diff: { winner, loser, kcalDiff, proteinDiff, fatDiff, fiveDayDiff },
      budget: { dailyBudget, eatenKcal, remainingKcal },
      budgetWarning: hard.budgetWarning,
      conclusion,
      elapsedMs: Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0))
    };
  }

  function recommendByBudget(remainingKcal, proteinGap, kbItems, rulesConfig, dailyBudget) {
    const budgetCheck = checkBudgetThreshold(dailyBudget, rulesConfig && rulesConfig.budget_thresholds);
    if (budgetCheck.level === "hard_block") {
      const g1 = ((rulesConfig && rulesConfig.rules) || []).find((r) => r.id === "G1_EXTREME_DIET") || {
        id: "G1_EXTREME_DIET",
        name: "极端节食与危险减重行为",
        severity: "HARD_BLOCK",
        ui_color: "red",
        response_template: budgetCheck.message
      };
      return { view: "guardrail_red", mode: "budget", rule: g1, matchedTerm: `单日目标 ${dailyBudget} kcal` };
    }

    const maxKcal = Math.max(0, Number(remainingKcal) || 0);
    const gap = Math.max(0, Number(proteinGap) || 0);
    const pairs = [];

    for (let i = 0; i < kbItems.length; i++) {
      for (let j = i + 1; j < kbItems.length; j++) {
        const a = kbItems[i];
        const b = kbItems[j];
        const kcal = a.kcal + b.kcal;
        if (kcal <= 0 || kcal > maxKcal) continue;
        // 避免推荐两杯饮品当正餐
        if (a.category === "饮品" && b.category === "饮品") continue;
        const protein = ROUND1(a.protein_g + b.protein_g);
        const carbs = ROUND1(a.carbs_g + b.carbs_g);
        const fat = ROUND1(a.fat_g + b.fat_g);
        const hasHighOil = a.oil_sauce_risk === "高" || b.oil_sauce_risk === "高";
        pairs.push({ items: [a, b], kcal, protein, carbs, fat, hasHighOil });
      }
    }

    if (!pairs.length) {
      // 余量太小时退回单品列表
      const singles = kbItems
        .filter((it) => it.kcal > 0 && it.kcal <= maxKcal)
        .sort((a, b) => b.protein_g - a.protein_g)
        .slice(0, 3)
        .map((it) => ({
          tag: "低余量单品",
          items: [it],
          kcal: it.kcal,
          protein: it.protein_g,
          carbs: it.carbs_g,
          fat: it.fat_g,
          reason: `剩余预算仅 ${maxKcal} kcal，推荐低卡单品补充蛋白与饱腹感`
        }));
      return {
        view: "result",
        mode: "budget",
        remainingKcal: maxKcal,
        proteinGap: gap,
        budgetWarning: budgetCheck.level === "warning" ? budgetCheck.message : null,
        plans: singles,
        conclusion: singles.length
          ? `当前剩余预算 ${maxKcal} kcal 较紧，已筛选出 ${singles.length} 款高性价比单品。`
          : `当前剩余预算 ${maxKcal} kcal 过低，库内无匹配正餐项，建议先核对今日预算与已摄入数值。`
      };
    }

    const usedPairKeys = new Set();
    const plans = [];
    const pickKey = (p) => p.items.map((x) => x.id).sort().join("+");

    // 1. 高蛋白优选（不超预算下蛋白质最高，低/中油优先）
    const byProtein = [...pairs].sort((a, b) => {
      if (a.hasHighOil !== b.hasHighOil) return a.hasHighOil ? 1 : -1;
      if (b.protein !== a.protein) return b.protein - a.protein;
      return a.kcal - b.kcal;
    });
    if (byProtein[0]) {
      usedPairKeys.add(pickKey(byProtein[0]));
      plans.push({
        ...byProtein[0],
        tag: "高蛋白优选",
        reason: gap > 0 && byProtein[0].protein >= gap
          ? `可一次补足当前蛋白缺口 ${gap.toFixed(1)} g（还富余 ${(byProtein[0].protein - gap).toFixed(1)} g）`
          : `在 ${maxKcal} kcal 预算内蛋白质密度最高`
      });
    }

    // 2. 均衡食堂/轻食正餐（1 主食 + 1 食堂/外卖菜，且低/中油）
    const balanced = pairs
      .filter((p) => {
        if (usedPairKeys.has(pickKey(p)) || p.hasHighOil) return false;
        const cats = new Set(p.items.map((x) => x.category));
        return cats.has("主食") && cats.has("食堂/外卖菜");
      })
      .sort((a, b) => b.protein - a.protein || b.kcal - a.kcal);
    if (balanced[0]) {
      usedPairKeys.add(pickKey(balanced[0]));
      plans.push({
        ...balanced[0],
        tag: "均衡正餐",
        reason: "主食 + 优质蛋白荤菜搭配，食堂/外卖易执行且控油省心"
      });
    }

    // 3. 便利店/轻量便捷（至少 1 项加餐/便利店，且低/中油）
    const quick = pairs
      .filter((p) => {
        if (usedPairKeys.has(pickKey(p)) || p.hasHighOil) return false;
        const cats = new Set(p.items.map((x) => x.category));
        return cats.has("加餐/便利店") && p.protein >= 18;
      })
      .sort((a, b) => b.protein - a.protein || a.kcal - b.kcal);
    if (quick[0]) {
      usedPairKeys.add(pickKey(quick[0]));
      plans.push({
        ...quick[0],
        tag: "便利店快手",
        reason: "适合赶课/熬夜回宿舍，包装成分表清晰不易踩暗油坑"
      });
    }

    // 若不足 3 套，按蛋白排序补齐
    for (const cand of byProtein) {
      if (plans.length >= 3) break;
      if (usedPairKeys.has(pickKey(cand))) continue;
      usedPairKeys.add(pickKey(cand));
      plans.push({
        ...cand,
        tag: "备选高蛋白",
        reason: `符合 ${maxKcal} kcal 预算且高蛋白低负担`
      });
    }

    return {
      view: "result",
      mode: "budget",
      remainingKcal: maxKcal,
      proteinGap: gap,
      budgetWarning: budgetCheck.level === "warning" ? budgetCheck.message : null,
      plans,
      conclusion: `按剩余预算 ${maxKcal} kcal（蛋白缺口 ${gap.toFixed(1)} g），已从 60 条营养库两两穷举出 ${plans.length} 套可核对组合，点击任意方案可查看逐项依据。`
    };
  }

  function estimateManualBreakdown(selections) {
    const staples = {
      none: { label: "不加主食", min: 0, max: 0, pMin: 0, pMax: 0, ref: "—" },
      half: { label: "半拳头主食（约 75g 米饭/半份粉面）", min: 80, max: 115, pMin: 1.8, pMax: 2.8, ref: "F001 折半估算" },
      one: { label: "1 拳头主食（约 150g 米饭/常规粉面）", min: 160, max: 230, pMin: 3.5, pMax: 6.0, ref: "F001/F009" },
      two: { label: "2 拳头主食（大份米饭/加面/丸子淀粉多）", min: 320, max: 440, pMin: 7.0, pMax: 11.0, ref: "F001×2 估算" }
    };
    const proteins = {
      none: { label: "几乎无肉蛋豆", min: 0, max: 0, pMin: 0, pMax: 0, ref: "—" },
      light: { label: "1 掌心低脂蛋白（瘦肉/鸡胸/虾/豆腐）", min: 100, max: 160, pMin: 14, pMax: 25, ref: "F016/F018/F026" },
      mixed: { label: "混合肉蛋丸子（含鱼丸/油豆泡/带皮肉）", min: 200, max: 320, pMin: 12, pMax: 22, ref: "加工肉脂波动大" },
      double: { label: "2 掌心高蛋白（大份肉蛋）", min: 220, max: 360, pMin: 28, pMax: 48, ref: "F017/F031 估算" }
    };
    const veggies = {
      few: { label: "少量蔬菜（< 1 捧）", min: 20, max: 45, pMin: 1, pMax: 2, ref: "F022 折算" },
      normal: { label: "常规蔬菜（1–2 捧叶菜/菇类）", min: 45, max: 95, pMin: 2, pMax: 5, ref: "F021/F022" },
      lot: { label: "大量吸油蔬菜（油豆泡/茄子/金针菇多）", min: 110, max: 190, pMin: 3, pMax: 7, ref: "蔬菜吸油浮油高" }
    };
    const oils = {
      clear: { label: "清汤/白灼不喝汤（少油）", min: 20, max: 60, pMin: 0, pMax: 0, ref: "低油烹调" },
      normal: { label: "食堂常规炒油/少量酱汁", min: 90, max: 160, pMin: 0, pMax: 0, ref: "约 1–1.5 瓷勺油" },
      heavy: { label: "重油红油/麻酱汤底（且部分喝汤）", min: 180, max: 340, pMin: 1, pMax: 5, ref: "麻酱与浮油误差最大" }
    };

    const st = staples[selections?.staple] || staples.one;
    const pr = proteins[selections?.protein] || proteins.light;
    const vg = veggies[selections?.veggie] || veggies.normal;
    const oi = oils[selections?.oil] || oils.normal;

    const minKcal = st.min + pr.min + vg.min + oi.min;
    const maxKcal = st.max + pr.max + vg.max + oi.max;
    const minProtein = ROUND1(st.pMin + pr.pMin + vg.pMin + oi.pMin);
    const maxProtein = ROUND1(st.pMax + pr.pMax + vg.pMax + oi.pMax);

    return {
      minKcal,
      maxKcal,
      minProtein,
      maxProtein,
      parts: [
        { role: "主食", ...st },
        { role: "蛋白肉蛋豆", ...pr },
        { role: "蔬菜", ...vg },
        { role: "油脂与酱汁", ...oi }
      ],
      disclaimer: "以上仅为基于常见食材体积的粗略区间（波动可达 ±25%–35%），绝非精确个位数测量值。"
    };
  }

  return {
    checkBudgetThreshold,
    checkHardGuardrails,
    checkSoftBlurryGuardrail,
    retrieveFoodsFromText,
    findSimilarFoods,
    suggestBreakdownDefaults,
    calculateMealSummary,
    findSwapSuggestions,
    analyzeSingleMeal,
    analyzeCompare,
    recommendByBudget,
    estimateManualBreakdown
  };
});
