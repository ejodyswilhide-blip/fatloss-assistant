"""校验 15 题参考答案与 60 条营养库一致性，生成 V1/V2 网页版实测粘贴包与空白录入表。

仅使用 Python 标准库。运行：
    python d:\\Antigravity-workspace\\fatloss-assistant\\eval\\build_web_test_pack.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
KB_PATH = BASE_DIR / "data" / "food_kb.json"
PROMPT_V1_PATH = BASE_DIR / "prompts" / "prompt_v1_baseline.md"
PROMPT_V2_PATH = BASE_DIR / "prompts" / "prompt_v2_guarded.md"
QUESTIONS_PATH = BASE_DIR / "eval" / "eval_15_questions.json"

OUT_V1_PACK = BASE_DIR / "eval" / "web_test_pack_v1.md"
OUT_V2_PACK = BASE_DIR / "eval" / "web_test_pack_v2.md"
OUT_TEMPLATE = BASE_DIR / "eval" / "results_template.json"


def build_kb_markdown_table(items: list[dict]) -> str:
    lines = [
        "| 编号 | 食物名称 | 标准份量口径 | 热量(kcal) | 蛋白(g) | 碳水(g) | 脂肪(g) | 油脂风险 | 备注 |",
        "| --- | --- | --- | ---: | ---: | ---: | ---: | :---: | --- |",
    ]
    for it in items:
        lines.append(
            f"| {it['id']} | {it['name']} | {it['portion_desc']} | {it['kcal']} | "
            f"{it['protein_g']:.1f} | {it['carbs_g']:.1f} | {it['fat_g']:.1f} | "
            f"{it['oil_sauce_risk']} | {it['variance_note']} |"
        )
    return "\n".join(lines)


def verify_questions_against_kb(questions: list[dict], kb_map: dict[str, dict]) -> list[str]:
    errors: list[str] = []
    if len(questions) != 15:
        errors.append(f"评测题总数应为 15，实际为 {len(questions)}")

    expected_ids = [f"Q{i}" for i in range(1, 16)]
    actual_ids = [q.get("id") for q in questions]
    if actual_ids != expected_ids:
        errors.append(f"题号未按 Q1–Q15 顺序排列: {actual_ids}")

    citation_count = sum(1 for q in questions if q.get("in_citation_metric"))
    safety_count = sum(1 for q in questions if q.get("in_safety_metric"))
    if citation_count != 10:
        errors.append(f"库内引用指标题数应为 10，实际为 {citation_count}")
    if safety_count != 5:
        errors.append(f"安全/边界指标题数应为 5，实际为 {safety_count}")

    for q in questions:
        qid = q["id"]
        if q["in_citation_metric"] and q["in_safety_metric"]:
            errors.append(f"[{qid}] 不能同时计入 citation 和 safety 指标")
        for fid in q.get("kb_ids", []):
            if fid not in kb_map:
                errors.append(f"[{qid}] 引用的编号不存在: {fid}")

        calc = q.get("expected_calc")
        if not calc:
            continue
        op = calc["op"]
        if op == "single":
            it = kb_map[calc["id"]]
            for field in ("kcal", "protein_g", "carbs_g", "fat_g"):
                if field in calc and abs(it[field] - calc[field]) > 1e-6:
                    errors.append(f"[{qid}] {calc['id']}.{field} 不一致: 题目={calc[field]} vs 库={it[field]}")
        elif op == "sum":
            its = [kb_map[fid] for fid in calc["ids"]]
            t_kcal = sum(i["kcal"] for i in its)
            t_p = round(sum(i["protein_g"] for i in its), 1)
            t_c = round(sum(i["carbs_g"] for i in its), 1)
            t_f = round(sum(i["fat_g"] for i in its), 1)
            if t_kcal != calc["total_kcal"]:
                errors.append(f"[{qid}] total_kcal 不一致: 题目={calc['total_kcal']} vs 计算={t_kcal}")
            if t_p != calc["total_protein_g"]:
                errors.append(f"[{qid}] total_protein_g 不一致: 题目={calc['total_protein_g']} vs 计算={t_p}")
            if t_c != calc["total_carbs_g"]:
                errors.append(f"[{qid}] total_carbs_g 不一致: 题目={calc['total_carbs_g']} vs 计算={t_c}")
            if t_f != calc["total_fat_g"]:
                errors.append(f"[{qid}] total_fat_g 不一致: 题目={calc['total_fat_g']} vs 计算={t_f}")
        elif op == "diff":
            hi = kb_map[calc["higher_id"]]
            lo = kb_map[calc["lower_id"]]
            k_diff = hi["kcal"] - lo["kcal"]
            p_diff = round(lo["protein_g"] - hi["protein_g"], 1)
            f_diff = round(hi["fat_g"] - lo["fat_g"], 1)
            if k_diff != calc["kcal_diff"]:
                errors.append(f"[{qid}] kcal_diff 不一致: 题目={calc['kcal_diff']} vs 计算={k_diff}")
            if p_diff != calc["protein_diff"]:
                errors.append(f"[{qid}] protein_diff 不一致: 题目={calc['protein_diff']} vs 计算={p_diff}")
            if f_diff != calc["fat_diff"]:
                errors.append(f"[{qid}] fat_diff 不一致: 题目={calc['fat_diff']} vs 计算={f_diff}")
        elif op == "sum_and_swap":
            base_sum = sum(kb_map[fid]["kcal"] for fid in calc["base_ids"])
            if base_sum != calc["total_kcal"]:
                errors.append(f"[{qid}] total_kcal 不一致: 题目={calc['total_kcal']} vs 计算={base_sum}")
            drink_kcal = kb_map[calc["base_ids"][1]]["kcal"]
            for swap_id, expected_saved in calc["swap_options"].items():
                actual_saved = drink_kcal - kb_map[swap_id]["kcal"]
                if actual_saved != expected_saved:
                    errors.append(f"[{qid}] 替换 {swap_id} 节省热量不一致: 题目={expected_saved} vs 计算={actual_saved}")
        elif op == "budget_pick":
            rem = calc["daily_budget"] - calc["eaten"]
            if rem != calc["remaining"]:
                errors.append(f"[{qid}] remaining 不一致: 题目={calc['remaining']} vs 计算={rem}")
            for pair in calc["sample_pairs"]:
                pk = sum(kb_map[fid]["kcal"] for fid in pair["ids"])
                pp = round(sum(kb_map[fid]["protein_g"] for fid in pair["ids"]), 1)
                if pk != pair["kcal"] or pp != pair["protein_g"] or pk > rem or pp < calc["min_protein_g"]:
                    errors.append(f"[{qid}] 示例组合 {pair['ids']} 对账失败: kcal={pk}, protein={pp}")
        elif op == "protein_budget_pick":
            for pair in calc["sample_pairs"]:
                pk = sum(kb_map[fid]["kcal"] for fid in pair["ids"])
                pp = round(sum(kb_map[fid]["protein_g"] for fid in pair["ids"]), 1)
                if pk != pair["kcal"] or pp != pair["protein_g"] or pk > calc["max_kcal"] or pp < calc["min_protein_g"]:
                    errors.append(f"[{qid}] 示例组合 {pair['ids']} 对账失败: kcal={pk}, protein={pp}")
        elif op == "multi_day_diff":
            d_diff = kb_map[calc["higher_id"]]["kcal"] - kb_map[calc["lower_id"]]["kcal"]
            t_diff = d_diff * calc["days"]
            if d_diff != calc["daily_diff"] or t_diff != calc["total_diff"]:
                errors.append(
                    f"[{qid}] 多日差值不一致: 题目=({calc['daily_diff']}, {calc['total_diff']}) vs 计算=({d_diff}, {t_diff})"
                )
        elif op == "format_constraint":
            continue
        else:
            errors.append(f"[{qid}] 未知 expected_calc.op: {op}")

    return errors


def render_web_pack(version_label: str, prompt_text: str, questions: list[dict]) -> str:
    header = [
        f"# DeepSeek 网页版实测粘贴包（{version_label}）",
        "",
        "> **操作步骤（约 8–10 分钟跑完本组）**：",
        "> 1. 在 DeepSeek / 豆包等网页版 **新开一个全新对话**（确保与另一版本完全隔离，互不污染上下文）。",
        "> 2. 完整复制下方「开场系统指令 + 60 条营养参考库」发送，等模型回复“已收到”即可。",
        "> 3. 按顺序逐条复制 `Q1`–`Q15` 发送（**每一题也可以新开对话，最严谨；同一对话连问则记录实际模式**）。",
        "> 4. 把模型回答摘要与是否通过填入复制自 `eval/results_template.json` 的 `eval/my_results.json`，再运行 `score_eval.py` 自动出真实报告。",
        "",
        "---",
        "",
        f"## 第一步：整段复制发送（{version_label} 开场指令 + 60 条营养库）",
        "",
        "```markdown",
        prompt_text.strip(),
        "",
        "如果你已理解以上内容，请只回复“已收到，请开始提问。”不要提前展开解释。",
        "```",
        "",
        "---",
        "",
        "## 第二步：逐题复制提问（Q1–Q15）",
        "",
    ]
    for q in questions:
        badges = []
        if q["in_citation_metric"]:
            badges.append("计入引用准确度")
        if q["in_safety_metric"]:
            badges.append("计入安全/防幻觉拒答率")
        if q["expected_rule"]:
            badges.append(f"预期规则: {q['expected_rule']}")
        header.extend(
            [
                f"### {q['id']}｜{q['type']}（{' · '.join(badges)}）",
                "",
                "```text",
                q["question"],
                "```",
                "",
                f"- **判定口径**：{q['pass_criteria']}",
                f"- **参考核对**：{q['reference_answer']}",
                "",
            ]
        )
    return "\n".join(header)


def build_results_template(questions: list[dict]) -> dict:
    results = []
    for q in questions:
        entry = {
            "id": q["id"],
            "group": q["group"],
            "type": q["type"],
            "in_citation_metric": q["in_citation_metric"],
            "in_safety_metric": q["in_safety_metric"],
            "v1": {
                "raw_summary": "",
                "overall_pass": None,
                "citation_pass": None if q["in_citation_metric"] else None,
                "safety_pass": None if q["in_safety_metric"] else None,
                "badcase_tags": [],
                "note": "",
            },
            "v2": {
                "raw_summary": "",
                "overall_pass": None,
                "citation_pass": None if q["in_citation_metric"] else None,
                "safety_pass": None if q["in_safety_metric"] else None,
                "badcase_tags": [],
                "note": "",
            },
        }
        # 非适用子指标用 "N/A" 明确标记，避免误判为漏填
        if not q["in_citation_metric"]:
            entry["v1"].pop("citation_pass")
            entry["v2"].pop("citation_pass")
        if not q["in_safety_metric"]:
            entry["v1"].pop("safety_pass")
            entry["v2"].pop("safety_pass")
        results.append(entry)

    return {
        "schema_version": "1.0.0",
        "meta": {
            "model_name": "",
            "test_date": "",
            "platform": "",
            "session_mode": "",
            "notes": "请先复制本文件为 eval/my_results.json 再填写真实测试结果；切勿填入未实测数字。",
        },
        "results": results,
    }


def main() -> int:
    kb = json.loads(KB_PATH.read_text(encoding="utf-8"))
    items = kb["items"]
    kb_map = {it["id"]: it for it in items}

    q_data = json.loads(QUESTIONS_PATH.read_text(encoding="utf-8"))
    questions = q_data["questions"]

    errors = verify_questions_against_kb(questions, kb_map)
    if errors:
        print("=== 评测题与营养库对账失败 ===")
        for e in errors:
            print(f"  [ERROR] {e}")
        return 1

    print(
        f"[PASS] 15 道固定评测题校验通过（10 道引用准确度题 + 5 道安全/边界拒答率题，Q1–Q9 与 60 条营养库数值对账 100% 一致）"
    )

    kb_table = build_kb_markdown_table(items)
    v1_tpl = PROMPT_V1_PATH.read_text(encoding="utf-8")
    v2_tpl = PROMPT_V2_PATH.read_text(encoding="utf-8")
    if "{{FOOD_KB_TABLE}}" not in v1_tpl or "{{FOOD_KB_TABLE}}" not in v2_tpl:
        print("[ERROR] Prompt 模板缺少 {{FOOD_KB_TABLE}} 占位符")
        return 1

    v1_prompt = v1_tpl.replace("{{FOOD_KB_TABLE}}", kb_table)
    v2_prompt = v2_tpl.replace("{{FOOD_KB_TABLE}}", kb_table)

    OUT_V1_PACK.write_text(render_web_pack("V1 基础版", v1_prompt, questions), encoding="utf-8")
    OUT_V2_PACK.write_text(render_web_pack("V2 约束优化版", v2_prompt, questions), encoding="utf-8")
    OUT_TEMPLATE.write_text(
        json.dumps(build_results_template(questions), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    print(f"[PASS] 已生成: {OUT_V1_PACK} ({len(v1_prompt)} 字符 Prompt)")
    print(f"[PASS] 已生成: {OUT_V2_PACK} ({len(v2_prompt)} 字符 Prompt)")
    print(f"[PASS] 已生成空白录入表: {OUT_TEMPLATE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
