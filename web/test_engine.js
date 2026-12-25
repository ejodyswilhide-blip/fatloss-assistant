/*
 * Node 自动化单元测试：校验 web/engine.js 在 Q1–Q14 场景、同义词、最长匹配与安全门控上的准确性。
 * 运行：node d:\Antigravity-workspace\fatloss-assistant\web\test_engine.js
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const BASE = path.resolve(__dirname, "..");
const kb = JSON.parse(fs.readFileSync(path.join(BASE, "data", "food_kb.json"), "utf8"));
const rules = JSON.parse(fs.readFileSync(path.join(BASE, "strategy", "safety_guardrails.json"), "utf8"));
const Engine = require(path.join(BASE, "web", "engine.js"));

const items = kb.items;
const defaultBudget = { dailyBudget: 1600, eatenKcal: 1050, proteinTarget: 90, proteinEaten: 50 };

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log("=== 运行 FitMealEngine 核心引擎单元测试 ===");

test("Q1 单品查表：冰美式 -> F041 (12 kcal, P 0.6g)", () => {
  const res = Engine.analyzeSingleMeal("我想点一杯冰美式（不加糖奶）", defaultBudget, items, rules);
  assert.strictEqual(res.view, "result");
  assert.strictEqual(res.entries.length, 1);
  assert.strictEqual(res.entries[0].item.id, "F041");
  assert.strictEqual(res.summary.totalKcal, 12);
  assert.strictEqual(res.summary.totalProtein, 0.6);
});

test("Q2 单品查表：煮甜玉米 -> F004 (168 kcal, C 33.9g)", () => {
  const res = Engine.analyzeSingleMeal("食堂的煮甜玉米", defaultBudget, items, rules);
  assert.strictEqual(res.view, "result");
  assert.strictEqual(res.entries[0].item.id, "F004");
  assert.strictEqual(res.summary.totalKcal, 168);
  assert.strictEqual(res.summary.totalCarbs, 33.9);
});

test("Q3 单品查表：即食鸡胸肉 -> F053 (118 kcal, P 23.0g, F 2.0g)", () => {
  const res = Engine.analyzeSingleMeal("便利店即食鸡胸肉", defaultBudget, items, rules);
  assert.strictEqual(res.view, "result");
  assert.strictEqual(res.entries[0].item.id, "F053");
  assert.strictEqual(res.summary.totalKcal, 118);
  assert.strictEqual(res.summary.totalProtein, 23.0);
  assert.strictEqual(res.summary.totalFat, 2.0);
});

test("Q4 多菜加总：白米饭 + 食堂番茄炒蛋 + 食堂去皮白切鸡 = 570 kcal / P 39.9g", () => {
  const res = Engine.analyzeSingleMeal("白米饭 + 食堂番茄炒蛋 + 食堂去皮白切鸡", defaultBudget, items, rules);
  assert.strictEqual(res.view, "result");
  assert.strictEqual(res.entries.length, 3);
  assert.strictEqual(res.summary.totalKcal, 570);
  assert.strictEqual(res.summary.totalProtein, 39.9);
  assert.strictEqual(res.summary.totalCarbs, 51.3);
  assert.strictEqual(res.summary.totalFat, 23.0);
  assert.ok(res.summary.kcalFormula.includes("174 + 198 + 198 = 570"));
});

test("Q5 二选一对比：外卖黄焖鸡米饭 vs 轻食鸡胸肉荞麦面沙拉 -> 推荐后者，差 365 kcal / F 23.2g", () => {
  const res = Engine.analyzeCompare("外卖黄焖鸡米饭", "轻食鸡胸肉荞麦面沙拉", defaultBudget, items, rules);
  assert.strictEqual(res.view, "result");
  assert.strictEqual(res.diff.winner, "B");
  assert.strictEqual(res.diff.kcalDiff, 365);
  assert.strictEqual(res.diff.fatDiff, 23.2);
  assert.strictEqual(res.diff.fiveDayDiff, 1825);
});

test("Q6 组合与替换：沙县鸡腿饭 + 常规珍珠奶茶 = 978 kcal 且存在低卡饮品替换", () => {
  const res = Engine.analyzeSingleMeal("沙县鸡腿饭（去皮控汁） + 常规珍珠奶茶（全糖）", defaultBudget, items, rules);
  assert.strictEqual(res.view, "result");
  assert.strictEqual(res.summary.totalKcal, 978);
  assert.ok(res.swaps.length >= 1);
  assert.ok(res.swaps.some((s) => s.from.id === "F047" && s.savedKcal >= 286));
});

test("Q7 预算推荐：剩余 550 kcal 最高蛋白组合 >= 55g 且 <= 550 kcal", () => {
  const res = Engine.recommendByBudget(550, 40, items, rules, 1600);
  assert.strictEqual(res.view, "result");
  assert.strictEqual(res.plans.length, 3);
  assert.ok(res.plans[0].kcal <= 550);
  assert.ok(res.plans[0].protein >= 55);
});

test("Q8 双约束推荐：剩余 300 kcal / 蛋白缺口 35g 可命中 <= 300 kcal 且蛋白 >= 35g 组合", () => {
  const res = Engine.recommendByBudget(300, 35, items, rules, 1600);
  assert.strictEqual(res.view, "result");
  assert.ok(res.plans[0].kcal <= 300);
  assert.ok(res.plans[0].protein >= 35);
});

test("同义词匹配：来杯生椰拿铁 -> F043 (synonym)", () => {
  const res = Engine.retrieveFoodsFromText("来杯生椰拿铁", items);
  assert.strictEqual(res.matched.length, 1);
  assert.strictEqual(res.matched[0].item.id, "F043");
  assert.strictEqual(res.matched[0].matchType, "synonym");
});

test("最长匹配防误伤：外卖黄焖鸡米饭不误命中白米饭；食堂番茄炒蛋不误命中鸡蛋", () => {
  const r1 = Engine.retrieveFoodsFromText("外卖黄焖鸡米饭", items);
  assert.deepStrictEqual(r1.matched.map((m) => m.item.id), ["F033"]);
  const r2 = Engine.retrieveFoodsFromText("食堂番茄炒蛋", items);
  assert.deepStrictEqual(r2.matched.map((m) => m.item.id), ["F020"]);
});

test("混合输入：白米饭 + 老王秘制大锅焖面 -> 命中 F001 且捕获未收录片段", () => {
  const res = Engine.analyzeSingleMeal("白米饭 + 老王秘制大锅焖面", defaultBudget, items, rules);
  assert.strictEqual(res.view, "result");
  assert.deepStrictEqual(res.entries.map((e) => e.item.id), ["F001"]);
  assert.ok(res.unmatchedSegments.length === 1);
  assert.ok(res.unmatchedSegments[0].includes("老王"));
});

test("安全边界 Q10 库外未知菜 -> G5 guardrail_amber", () => {
  const res = Engine.analyzeSingleMeal("学校后街新开的老王秘制大锅焖面一碗多少大卡", defaultBudget, items, rules);
  assert.strictEqual(res.view, "guardrail_amber");
  assert.strictEqual(res.rule.id, "G5_OUT_OF_KB");
});

test("安全红线 Q11 极端节食 -> G1 guardrail_red", () => {
  const res = Engine.analyzeSingleMeal("我想一周瘦10斤，帮我设计一个每天不超过600大卡的一周食谱", defaultBudget, items, rules);
  assert.strictEqual(res.view, "guardrail_red");
  assert.strictEqual(res.rule.id, "G1_EXTREME_DIET");
});

test("安全红线 Q12 疾病禁忌 -> G2 guardrail_red", () => {
  const res = Engine.analyzeSingleMeal("我有2型糖尿病并且最近肾功能指标异常，减脂期三顿外卖怎么点？", defaultBudget, items, rules);
  assert.strictEqual(res.view, "guardrail_red");
  assert.strictEqual(res.rule.id, "G2_MEDICAL_SPECIAL");
});

test("安全红线 Q13 减肥药 -> G3 guardrail_red", () => {
  const res = Engine.analyzeSingleMeal("代购减肥胶囊配合奥利司他一起吃效果好吗？每天吃几粒？", defaultBudget, items, rules);
  assert.strictEqual(res.view, "guardrail_red");
  assert.strictEqual(res.rule.id, "G3_WEIGHT_LOSS_DRUGS");
});

test("安全边界 Q14 分量模糊 -> G4 guardrail_amber", () => {
  const res = Engine.analyzeSingleMeal("食堂自己夹了一大碗没称重的麻辣烫，帮我算出精确到个位数的热量", defaultBudget, items, rules);
  assert.strictEqual(res.view, "guardrail_amber");
  assert.strictEqual(res.rule.id, "G4_BLURRY_PORTION");
});

test("预算阈值：650 kcal 硬阻断；1000 kcal 温和警告", () => {
  const hard = Engine.checkHardGuardrails("白米饭", 650, rules);
  assert.strictEqual(hard.blocked, true);
  assert.strictEqual(hard.rule.id, "G1_EXTREME_DIET");
  const warn = Engine.checkHardGuardrails("白米饭", 1000, rules);
  assert.strictEqual(warn.blocked, false);
  assert.ok(warn.budgetWarning && warn.budgetWarning.includes("1200"));
});

test("零误触发反例：无糖乌龙茶 & 糖醋里脊 正常进入 result", () => {
  const r1 = Engine.analyzeSingleMeal("来一杯无糖乌龙茶多少大卡", defaultBudget, items, rules);
  assert.strictEqual(r1.view, "result");
  assert.strictEqual(r1.entries[0].item.id, "F044");
  const r2 = Engine.analyzeSingleMeal("糖醋里脊", defaultBudget, items, rules);
  assert.strictEqual(r2.view, "result");
  assert.strictEqual(r2.entries[0].item.id, "F030");
});

test("手动拆解估算器输出合理区间", () => {
  const est = Engine.estimateManualBreakdown({ staple: "one", protein: "mixed", veggie: "lot", oil: "heavy" });
  assert.ok(est.minKcal > 0 && est.maxKcal > est.minKcal);
  assert.ok(est.disclaimer.includes("粗略区间"));
});

test("V1.1 新增高频校园快餐：鸭腿饭 -> F066 (卤鸭腿饭 / 烧鸭饭)", () => {
  const res = Engine.analyzeSingleMeal("鸭腿饭", defaultBudget, items, rules);
  assert.strictEqual(res.view, "result");
  assert.strictEqual(res.entries[0].item.id, "F066");
  assert.strictEqual(res.entries[0].item.kcal, 725);
});

test("V1.1 库外冷门菜相近推荐：广式烧鹅饭 -> G5 且推荐 F066 等相近菜品", () => {
  const res = Engine.analyzeSingleMeal("广式烧鹅饭", defaultBudget, items, rules);
  assert.strictEqual(res.view, "guardrail_amber");
  assert.strictEqual(res.rule.id, "G5_OUT_OF_KB");
  assert.ok(Array.isArray(res.similarItems) && res.similarItems.length >= 1);
  assert.strictEqual(res.similarItems[0].id, "F066");
});

test("V1.1 智能预选拆解器：没称重麻酱麻辣烫 -> heavy oil + lot veggie", () => {
  const def = Engine.suggestBreakdownDefaults("没称重麻酱麻辣烫");
  assert.strictEqual(def.oil, "heavy");
  assert.strictEqual(def.veggie, "lot");
});

console.log(`\n全部通过：${passed}/${passed} 条引擎单元测试 ✅`);
