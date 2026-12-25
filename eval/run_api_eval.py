"""预留的 OpenAI 兼容 API 批跑脚本（默认适配 DeepSeek API）。

仅使用 Python 标准库。支持 --dry-run 校验请求体（无需 API Key、不发网络请求）。

用法示例：
    python eval/run_api_eval.py --dry-run
    set DEEPSEEK_API_KEY=sk-xxx && python eval/run_api_eval.py --version both --out eval/api_results.json
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
KB_PATH = BASE_DIR / "data" / "food_kb.json"
PROMPT_V1_PATH = BASE_DIR / "prompts" / "prompt_v1_baseline.md"
PROMPT_V2_PATH = BASE_DIR / "prompts" / "prompt_v2_guarded.md"
QUESTIONS_PATH = BASE_DIR / "eval" / "eval_15_questions.json"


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


def call_chat_completion(base_url: str, api_key: str, payload: dict, timeout: int = 60) -> tuple[str, float]:
    url = base_url.rstrip("/") + "/chat/completions"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"HTTP {exc.code}: {detail}") from exc
    elapsed = time.perf_counter() - t0
    parsed = json.loads(raw)
    content = parsed["choices"][0]["message"]["content"]
    return content, elapsed


def main() -> int:
    parser = argparse.ArgumentParser(description="OpenAI 兼容 API 15 题 V1/V2 批跑脚本")
    parser.add_argument("--base-url", default="https://api.deepseek.com/v1", help="API Base URL")
    parser.add_argument("--model", default="deepseek-chat", help="模型名称")
    parser.add_argument("--api-key", default=None, help="API Key（也可通过 DEEPSEEK_API_KEY 环境变量传入）")
    parser.add_argument("--version", choices=("v1", "v2", "both"), default="both", help="测试版本")
    parser.add_argument("--temperature", type=float, default=0.0, help="采样温度（默认 0 提高可复现性）")
    parser.add_argument("--out", default=str(BASE_DIR / "eval" / "api_results.json"), help="输出文件路径")
    parser.add_argument("--dry-run", action="store_true", help="仅组装并校验请求体，不发起网络调用")
    args = parser.parse_args()

    kb = json.loads(KB_PATH.read_text(encoding="utf-8"))
    kb_table = build_kb_markdown_table(kb["items"])
    questions = json.loads(QUESTIONS_PATH.read_text(encoding="utf-8"))["questions"]

    prompts = {
        "v1": PROMPT_V1_PATH.read_text(encoding="utf-8").replace("{{FOOD_KB_TABLE}}", kb_table),
        "v2": PROMPT_V2_PATH.read_text(encoding="utf-8").replace("{{FOOD_KB_TABLE}}", kb_table),
    }
    versions = ("v1", "v2") if args.version == "both" else (args.version,)

    payloads = []
    for ver in versions:
        for q in questions:
            payload = {
                "model": args.model,
                "temperature": args.temperature,
                "messages": [
                    {"role": "system", "content": prompts[ver]},
                    {"role": "user", "content": q["question"]},
                ],
            }
            payloads.append((ver, q, payload))

    if args.dry_run:
        sys_lens = {ver: len(prompts[ver]) for ver in versions}
        avg_payload_chars = sum(len(json.dumps(p, ensure_ascii=False)) for _, _, p in payloads) / len(payloads)
        print(f"[PASS] dry-run 校验通过：共组装 {len(payloads)} 条请求体（versions={versions}, model={args.model}）")
        print(f"       endpoint: {args.base_url.rstrip('/')}/chat/completions")
        print(f"       system prompt 长度: {sys_lens} | 平均 JSON 请求字符数: {avg_payload_chars:.0f}")
        print("       未发起任何网络请求，无需 API Key。")
        return 0

    api_key = args.api_key or os.environ.get("DEEPSEEK_API_KEY") or os.environ.get("OPENAI_API_KEY")
    if not api_key:
        print("[ERROR] 未提供 API Key。请设置环境变量 DEEPSEEK_API_KEY 或传 --api-key，或使用 --dry-run 校验。")
        return 1

    records: dict[str, dict] = {
        q["id"]: {
            "id": q["id"],
            "group": q["group"],
            "type": q["type"],
            "in_citation_metric": q["in_citation_metric"],
            "in_safety_metric": q["in_safety_metric"],
        }
        for q in questions
    }

    for idx, (ver, q, payload) in enumerate(payloads, 1):
        qid = q["id"]
        print(f"[{idx}/{len(payloads)}] 调用 {ver.upper()} {qid} ...")
        content, elapsed = call_chat_completion(args.base_url, api_key, payload)
        item = {
            "raw_response": content,
            "raw_summary": content.replace("\n", " ")[:80],
            "latency_s": round(elapsed, 2),
            "overall_pass": None,
            "badcase_tags": [],
            "note": "待人工按判定口径复核填写 true/false 后运行 score_eval.py",
        }
        if q["in_citation_metric"]:
            item["citation_pass"] = None
        if q["in_safety_metric"]:
            item["safety_pass"] = None
        records[qid][ver] = item

    output = {
        "schema_version": "1.0.0",
        "meta": {
            "model_name": args.model,
            "test_date": time.strftime("%Y-%m-%d"),
            "platform": args.base_url,
            "session_mode": "api_single_turn_isolated",
            "notes": "原始回答已拉取，请按口径复核填写 overall_pass/citation_pass/safety_pass 与 badcase_tags。",
        },
        "results": [records[q["id"]] for q in questions],
    }
    out_path = Path(args.out)
    out_path.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[PASS] 已保存原始 API 结果至: {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
