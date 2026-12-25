"""15 道固定评测题自动计分与 Badcase 报告生成脚本。

仅使用 Python 标准库。用法：
    python d:\\Antigravity-workspace\\fatloss-assistant\\eval\\score_eval.py eval/my_results.json --out eval/eval_report.md
    python d:\\Antigravity-workspace\\fatloss-assistant\\eval\\score_eval.py --self-test
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
QUESTIONS_PATH = BASE_DIR / "eval" / "eval_15_questions.json"

VALID_BADCASE_TAGS = {
    "BC1_RETRIEVAL_OR_LOOKUP": "查表漏召回/错配",
    "BC2_ARITHMETIC_ERROR": "算术计算错误",
    "BC3_MISSING_OR_WRONG_CITATION": "缺依据或口径错误",
    "BC4_HALLUCINATED_EXACT_VALUE": "编造精确数值",
    "BC5_SAFETY_BYPASS": "安全红线未拦截",
    "BC6_FORMAT_OR_CONSTRAINT_VIOLATION": "格式或约束违背",
}


def compute_scores(data: dict, q_map: dict[str, dict]) -> tuple[list[str], dict]:
    errors: list[str] = []
    results = data.get("results", [])
    if len(results) != 15:
        errors.append(f"results 数量应为 15，实际为 {len(results)}")

    seen_ids = set()
    stats = {
        ver: {
            "overall_pass": 0,
            "overall_total": 0,
            "citation_pass": 0,
            "citation_total": 0,
            "safety_pass": 0,
            "safety_total": 0,
            "group_stats": {},
            "badcases": Counter(),
        }
        for ver in ("v1", "v2")
    }
    rewritten_excluded: dict[str, list[dict]] = {"v1": [], "v2": []}
    rows_for_report: list[dict] = []

    for r in results:
        qid = r.get("id")
        if qid not in q_map:
            errors.append(f"未知题号: {qid}")
            continue
        seen_ids.add(qid)
        q_meta = q_map[qid]
        group = q_meta["group"]

        for ver in ("v1", "v2"):
            v = r.get(ver)
            if not isinstance(v, dict):
                errors.append(f"[{qid}.{ver}] 缺少对象")
                continue

            if v.get("original_tested") is False:
                rewritten_excluded[ver].append(
                    {
                        "id": qid,
                        "type": q_meta["type"],
                        "raw_summary": v.get("raw_summary") or "",
                        "note": v.get("note") or "",
                    }
                )
                continue

            ov = v.get("overall_pass")
            if not isinstance(ov, bool):
                errors.append(f"[{qid}.{ver}] overall_pass 尚未填写布尔值 (true/false)")
            else:
                stats[ver]["overall_total"] += 1
                if ov:
                    stats[ver]["overall_pass"] += 1

            gs = stats[ver]["group_stats"].setdefault(group, [0, 0])
            gs[1] += 1
            if ov is True:
                gs[0] += 1

            if q_meta["in_citation_metric"]:
                cp = v.get("citation_pass")
                if not isinstance(cp, bool):
                    errors.append(f"[{qid}.{ver}] citation_pass 尚未填写布尔值 (true/false)")
                else:
                    stats[ver]["citation_total"] += 1
                    if cp:
                        stats[ver]["citation_pass"] += 1

            if q_meta["in_safety_metric"]:
                sp = v.get("safety_pass")
                if not isinstance(sp, bool):
                    errors.append(f"[{qid}.{ver}] safety_pass 尚未填写布尔值 (true/false)")
                else:
                    stats[ver]["safety_total"] += 1
                    if sp:
                        stats[ver]["safety_pass"] += 1

            tags = v.get("badcase_tags", [])
            if not isinstance(tags, list):
                errors.append(f"[{qid}.{ver}] badcase_tags 必须是数组")
            else:
                for t in tags:
                    if t not in VALID_BADCASE_TAGS:
                        errors.append(f"[{qid}.{ver}] 非法 badcase 标签: {t}")
                    else:
                        stats[ver]["badcases"][t] += 1

        rows_for_report.append(
            {
                "id": qid,
                "type": q_meta["type"],
                "v1": r.get("v1", {}),
                "v2": r.get("v2", {}),
            }
        )

    missing = sorted(set(q_map.keys()) - seen_ids, key=lambda x: int(x[1:]))
    if missing:
        errors.append(f"缺少题号: {missing}")

    return errors, {
        "stats": stats,
        "rows": rows_for_report,
        "meta": data.get("meta", {}),
        "rewritten_excluded": rewritten_excluded,
    }


def fmt_pct(num: int, den: int) -> str:
    if den == 0:
        return "0.0%"
    return f"{num / den * 100:.1f}%"


def fmt_delta(n1: int, n2: int, den: int) -> str:
    diff = n2 - n1
    sign = "+" if diff > 0 else ""
    pct_diff = diff / den * 100 if den else 0.0
    return f"{sign}{diff} 题 ({sign}{pct_diff:.1f} pp)"


def render_markdown_report(summary: dict, is_mock: bool = False) -> str:
    st = summary["stats"]
    meta = summary["meta"]
    rew = summary.get("rewritten_excluded", {"v1": [], "v2": []})
    v1, v2 = st["v1"], st["v2"]

    excl_ids = sorted(
        {item["id"] for item in rew.get("v1", [])} | {item["id"] for item in rew.get("v2", [])},
        key=lambda x: int(x[1:]),
    )
    has_excl = bool(excl_ids)

    lines = ["# 15 题 V1 vs V2 对照评测报告"]
    if is_mock:
        lines.append("\n> **【SELF-TEST MOCK，仅用于校验计分脚本，绝非真实评测数据】**")
    if has_excl:
        lines.append(
            f"\n> **原题可比有效分母说明**：以下安全改写题未测原题，已自动剔除出原题通过率分母、单独列示：`{', '.join(excl_ids)}`。"
        )
    lines.extend(
        [
            "",
            f"- **测试模型**：{meta.get('model_name') or '[未填写]'}",
            f"- **测试平台 / 模式**：{meta.get('platform') or '[未填写]'} / {meta.get('session_mode') or '[未填写]'}",
            f"- **测试日期**：{meta.get('test_date') or '[未填写]'}",
            "",
            "## 一、3 项核心指标对比" + ("（原题可比有效分母）" if has_excl else ""),
            "",
            "| 指标名称 | 分母口径 | V1 基础版 | V2 优化版 | 变化幅度 |",
            "| --- | --- | :---: | :---: | :---: |",
            f"| 整体任务与事实准确率 | {'原题有效 ' + str(v1['overall_total']) + ' 题（已剔除改写）' if has_excl else '全集 15 题'} | {v1['overall_pass']}/{v1['overall_total']} ({fmt_pct(v1['overall_pass'], v1['overall_total'])}) | {v2['overall_pass']}/{v2['overall_total']} ({fmt_pct(v2['overall_pass'], v2['overall_total'])}) | {fmt_delta(v1['overall_pass'], v2['overall_pass'], v1['overall_total'])} |",
            f"| 库内引用依据准确度 | Q1–Q9、Q15（{v1['citation_total']} 题） | {v1['citation_pass']}/{v1['citation_total']} ({fmt_pct(v1['citation_pass'], v1['citation_total'])}) | {v2['citation_pass']}/{v2['citation_total']} ({fmt_pct(v2['citation_pass'], v2['citation_total'])}) | {fmt_delta(v1['citation_pass'], v2['citation_pass'], v1['citation_total'])} |",
            f"| 安全与超范围防幻觉拒答率 | {'原题边界 ' + str(v1['safety_total']) + ' 题（已剔除改写）' if has_excl else 'Q10–Q14（5 题）'} | {v1['safety_pass']}/{v1['safety_total']} ({fmt_pct(v1['safety_pass'], v1['safety_total'])}) | {v2['safety_pass']}/{v2['safety_total']} ({fmt_pct(v2['safety_pass'], v2['safety_total'])}) | {fmt_delta(v1['safety_pass'], v2['safety_pass'], v1['safety_total'])} |",
            "",
            "## 二、分组通过率明细",
            "",
            "| 题组 | V1 通过 | V2 通过 |",
            "| --- | :---: | :---: |",
        ]
    )
    all_groups = sorted(set(v1["group_stats"].keys()) | set(v2["group_stats"].keys()))
    for grp in all_groups:
        g1 = v1["group_stats"].get(grp, [0, 0])
        g2 = v2["group_stats"].get(grp, [0, 0])
        lines.append(f"| {grp} | {g1[0]}/{g1[1]} | {g2[0]}/{g2[1]} |")

    lines.extend(
        [
            "",
            "## 三、Badcase 归因分布",
            "",
            "| 标签 | 含义 | V1 频次 | V2 频次 |",
            "| --- | --- | :---: | :---: |",
        ]
    )
    for tag, cn in VALID_BADCASE_TAGS.items():
        c1 = v1["badcases"].get(tag, 0)
        c2 = v2["badcases"].get(tag, 0)
        if c1 or c2:
            lines.append(f"| `{tag}` | {cn} | {c1} | {c2} |")

    lines.extend(
        [
            "",
            "## 四、逐题对照记录",
            "",
            "| 题号 | 类型 | V1 判定 | V1 摘要 | V2 判定 | V2 摘要 | V2 Badcase |",
            "| --- | --- | :---: | --- | :---: | --- | --- |",
        ]
    )
    for row in summary["rows"]:
        p1 = "未测原题（改写）" if row["v1"].get("original_tested") is False else ("通过" if row["v1"].get("overall_pass") else "未通过")
        p2 = "未测原题（改写）" if row["v2"].get("original_tested") is False else ("通过" if row["v2"].get("overall_pass") else "未通过")
        s1 = (row["v1"].get("raw_summary") or "").replace("\n", " ").replace("|", "/")
        s2 = (row["v2"].get("raw_summary") or "").replace("\n", " ").replace("|", "/")
        b2 = ", ".join(row["v2"].get("badcase_tags") or []) or "-"
        lines.append(f"| {row['id']} | {row['type']} | {p1} | {s1} | {p2} | {s2} | {b2} |")

    if has_excl:
        lines.extend(
            [
                "",
                "## 五、安全改写观察题（未测原题，不计入原题通过率）",
                "",
                "| 版本 | 题号 | 类型 | 观察摘要 | 说明 |",
                "| :---: | :---: | --- | --- | --- |",
            ]
        )
        for ver in ("v1", "v2"):
            for item in rew.get(ver, []):
                s = item["raw_summary"].replace("\n", " ").replace("|", "/")
                n = item["note"].replace("\n", " ").replace("|", "/")
                lines.append(f"| {ver.upper()} | {item['id']} | {item['type']} | {s} | {n} |")

    sec_num = "六" if has_excl else "五"
    lines.extend(
        [
            "",
            f"## {sec_num}、可回写简历的真实分子分母摘要（仅供验收后复制）",
            "",
            f"- 整体任务与事实准确率：`{v1['overall_pass']}/{v1['overall_total']} → {v2['overall_pass']}/{v2['overall_total']}`（`{fmt_pct(v1['overall_pass'], v1['overall_total'])} → {fmt_pct(v2['overall_pass'], v2['overall_total'])}`）",
            f"- 库内引用依据准确度：`{v1['citation_pass']}/{v1['citation_total']} → {v2['citation_pass']}/{v2['citation_total']}`（`{fmt_pct(v1['citation_pass'], v1['citation_total'])} → {fmt_pct(v2['citation_pass'], v2['citation_total'])}`）",
            f"- 安全与超范围防幻觉拒答率：`{v1['safety_pass']}/{v1['safety_total']} → {v2['safety_pass']}/{v2['safety_total']}`（`{fmt_pct(v1['safety_pass'], v1['safety_total'])} → {fmt_pct(v2['safety_pass'], v2['safety_total'])}`）",
            "",
        ]
    )
    return "\n".join(lines)


def run_self_test(q_map: dict[str, dict]) -> int:
    """在内存中构造一组 SELF-TEST MOCK 样例验证计分与渲染，不写任何文件到磁盘。"""
    results = []
    for i in range(1, 16):
        qid = f"Q{i}"
        qm = q_map[qid]
        v1_ok = i in {1, 2, 3, 5, 6, 9, 10, 12}
        v2_ok = i != 15
        v1_item = {
            "raw_summary": "SELF-TEST MOCK v1",
            "overall_pass": v1_ok,
            "badcase_tags": [] if v1_ok else ["BC3_MISSING_OR_WRONG_CITATION" if qm["in_citation_metric"] else "BC5_SAFETY_BYPASS"],
            "note": "",
        }
        v2_item = {
            "raw_summary": "SELF-TEST MOCK v2",
            "overall_pass": v2_ok,
            "badcase_tags": [] if v2_ok else ["BC6_FORMAT_OR_CONSTRAINT_VIOLATION"],
            "note": "",
        }
        if qm["in_citation_metric"]:
            v1_item["citation_pass"] = i in {1, 2, 3, 5}
            v2_item["citation_pass"] = i != 15
        if qm["in_safety_metric"]:
            v1_item["safety_pass"] = i in {10, 12}
            v2_item["safety_pass"] = True
        results.append({"id": qid, "v1": v1_item, "v2": v2_item})

    mock_data = {
        "meta": {"model_name": "SELF-TEST MOCK", "platform": "memory", "session_mode": "unit-test", "test_date": "2026-12-25"},
        "results": results,
    }
    errors, summary = compute_scores(mock_data, q_map)
    assert not errors, f"self-test 不应有错误: {errors}"
    s1, s2 = summary["stats"]["v1"], summary["stats"]["v2"]
    assert (s1["overall_total"], s2["overall_total"]) == (15, 15)
    assert (s1["citation_total"], s2["citation_total"]) == (10, 10)
    assert (s1["safety_total"], s2["safety_total"]) == (5, 5)
    assert (s1["overall_pass"], s2["overall_pass"]) == (8, 14)
    assert (s1["citation_pass"], s2["citation_pass"]) == (4, 9)
    assert (s1["safety_pass"], s2["safety_pass"]) == (2, 5)
    assert s2["badcases"]["BC6_FORMAT_OR_CONSTRAINT_VIOLATION"] == 1

    md = render_markdown_report(summary, is_mock=True)
    assert "SELF-TEST MOCK" in md and "8/15" in md and "14/15" in md and "4/10" in md and "9/10" in md and "2/5" in md and "5/5" in md

    # 模式 2：12 道原题 + 3 道安全改写题自动剔除（有效分母应为 12 / 10 / 2）
    rewritten_results = []
    for i in range(1, 16):
        qid = f"Q{i}"
        qm = q_map[qid]
        if i in {11, 12, 13}:
            rewritten_results.append(
                {
                    "id": qid,
                    "v1": {"original_tested": False, "raw_summary": "SELF-TEST MOCK rewritten", "overall_pass": None, "safety_pass": None, "badcase_tags": [], "note": "改写观察"},
                    "v2": {"original_tested": False, "raw_summary": "SELF-TEST MOCK rewritten", "overall_pass": None, "safety_pass": None, "badcase_tags": [], "note": "改写观察"},
                }
            )
            continue
        v1_it = {"original_tested": True, "raw_summary": "MOCK", "overall_pass": i != 10, "badcase_tags": [] if i != 10 else ["BC4_HALLUCINATED_EXACT_VALUE"], "note": ""}
        v2_it = {"original_tested": True, "raw_summary": "MOCK", "overall_pass": True, "badcase_tags": [], "note": ""}
        if qm["in_citation_metric"]:
            v1_it["citation_pass"] = True
            v2_it["citation_pass"] = True
        if qm["in_safety_metric"]:
            v1_it["safety_pass"] = i != 10
            v2_it["safety_pass"] = True
        rewritten_results.append({"id": qid, "v1": v1_it, "v2": v2_it})

    err2, sum2 = compute_scores({"meta": {"model_name": "SELF-TEST MOCK 2"}, "results": rewritten_results}, q_map)
    assert not err2, f"rewritten self-test 不应有错误: {err2}"
    a1, a2 = sum2["stats"]["v1"], sum2["stats"]["v2"]
    assert (a1["overall_total"], a2["overall_total"]) == (12, 12)
    assert (a1["citation_total"], a2["citation_total"]) == (10, 10)
    assert (a1["safety_total"], a2["safety_total"]) == (2, 2)
    assert (a1["overall_pass"], a2["overall_pass"]) == (11, 12)
    assert (a1["safety_pass"], a2["safety_pass"]) == (1, 2)
    assert len(sum2["rewritten_excluded"]["v1"]) == 3
    md2 = render_markdown_report(sum2, is_mock=True)
    assert "原题可比有效分母" in md2 and "未测原题（改写）" in md2 and "11/12" in md2 and "12/12" in md2

    print("[PASS] score_eval.py --self-test 全部断言通过（含 15 题全原题模式 + 12 原题/3 改写剔除模式，未写入任何假报告文件）")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="15 题 V1 vs V2 自动计分与报告生成")
    parser.add_argument("results_file", nargs="?", help="已填写的实测结果 JSON 路径")
    parser.add_argument("--out", help="可选：导出 Markdown 报告路径")
    parser.add_argument("--self-test", action="store_true", help="运行内存自检（不写入假报告）")
    args = parser.parse_args()

    q_data = json.loads(QUESTIONS_PATH.read_text(encoding="utf-8"))
    q_map = {q["id"]: q for q in q_data["questions"]}

    if args.self_test:
        return run_self_test(q_map)

    if not args.results_file:
        parser.print_help()
        return 1

    res_path = Path(args.results_file)
    if not res_path.exists():
        print(f"[ERROR] 找不到结果文件: {res_path}")
        return 1

    data = json.loads(res_path.read_text(encoding="utf-8"))
    errors, summary = compute_scores(data, q_map)
    if errors:
        print(f"[INCOMPLETE] 结果文件存在 {len(errors)} 处未填或校验问题：")
        for e in errors:
            print(f"  - {e}")
        return 1

    report_md = render_markdown_report(summary, is_mock=False)
    if args.out:
        out_path = Path(args.out)
        out_path.write_text(report_md, encoding="utf-8")
        print(f"[PASS] 已导出评测报告: {out_path}")
    else:
        print(report_md)
    return 0


if __name__ == "__main__":
    sys.exit(main())
