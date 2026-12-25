"""单一数据源同步与便携版单文件 HTML 打包脚本。

功能：
1. 读取 data/food_kb.json、strategy/safety_guardrails.json、prompts/prompt_v2_guarded.md；
2. 生成 web/embedded_data.js（解决直接双击 file:// 打开时的跨域读取限制）；
3. 将 web/index.html + styles.css + embedded_data.js + engine.js + app.js 内联打包成
   完全自包含的 web/fitmeal_demo_portable.html（可直接微信发给同学打开试用）。

仅使用 Python 标准库。运行：
    python d:\\Antigravity-workspace\\fatloss-assistant\\web\\sync_data.py
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"

KB_PATH = BASE_DIR / "data" / "food_kb.json"
RULES_PATH = BASE_DIR / "strategy" / "safety_guardrails.json"
PROMPT_V2_PATH = BASE_DIR / "prompts" / "prompt_v2_guarded.md"

EMBEDDED_OUT = WEB_DIR / "embedded_data.js"
INDEX_HTML = WEB_DIR / "index.html"
STYLES_CSS = WEB_DIR / "styles.css"
ENGINE_JS = WEB_DIR / "engine.js"
APP_JS = WEB_DIR / "app.js"
PORTABLE_OUT = WEB_DIR / "fitmeal_demo_portable.html"


def escape_inline_script(js_text: str) -> str:
    # 防止内联脚本中出现字面 </script> 提前闭合 HTML 标签
    return re.sub(r"</script", r"<\/script", js_text, flags=re.IGNORECASE)


def main() -> int:
    kb = json.loads(KB_PATH.read_text(encoding="utf-8"))
    guardrails = json.loads(RULES_PATH.read_text(encoding="utf-8"))
    prompt_v2 = PROMPT_V2_PATH.read_text(encoding="utf-8")

    payload = {
        "kb": kb,
        "guardrails": guardrails,
        "promptV2Template": prompt_v2,
    }
    embedded_js = (
        "// 自动生成文件：由 web/sync_data.py 从单一数据源同步，请勿手动改写。\n"
        "window.FITMEAL_DATA = "
        + json.dumps(payload, ensure_ascii=False)
        + ";\n"
    )
    EMBEDDED_OUT.write_text(embedded_js, encoding="utf-8")
    print(f"[PASS] 已生成 {EMBEDDED_OUT}（包含 {len(kb['items'])} 条营养参考库与 {len(guardrails['rules'])} 条规则）")

    html = INDEX_HTML.read_text(encoding="utf-8")
    css = STYLES_CSS.read_text(encoding="utf-8")
    engine = ENGINE_JS.read_text(encoding="utf-8")
    app = APP_JS.read_text(encoding="utf-8")

    html_portable = re.sub(
        r'<link\s+rel="stylesheet"\s+href="styles\.css(?:\?[^"]*)?">',
        lambda _m: f"<style>\n{css}\n</style>",
        html,
    )
    html_portable = re.sub(
        r'<script\s+src="embedded_data\.js(?:\?[^"]*)?"></script>',
        lambda _m: f"<script>\n{escape_inline_script(embedded_js)}\n</script>",
        html_portable,
    )
    html_portable = re.sub(
        r'<script\s+src="engine\.js(?:\?[^"]*)?"></script>',
        lambda _m: f"<script>\n{escape_inline_script(engine)}\n</script>",
        html_portable,
    )
    html_portable = re.sub(
        r'<script\s+src="app\.js(?:\?[^"]*)?"></script>',
        lambda _m: f"<script>\n{escape_inline_script(app)}\n</script>",
        html_portable,
    )

    # 校验无外部本地依赖残留（兼容 ?v= 查询参数）
    leftovers = []
    for asset in ("styles.css", "embedded_data.js", "engine.js", "app.js"):
        pat = rf'(?:href|src)="{re.escape(asset)}(?:\?[^"]*)?"'
        if re.search(pat, html_portable):
            leftovers.append(asset)
    if leftovers:
        print(f"[ERROR] 便携版仍残留未内联引用: {leftovers}")
        return 1
    if '"F080"' not in html_portable or '"F001"' not in html_portable:
        print("[ERROR] 便携版未包含完整 80 条营养参考库数据")
        return 1

    PORTABLE_OUT.write_text(html_portable, encoding="utf-8")
    size_kb = PORTABLE_OUT.stat().st_size / 1024
    print(f"[PASS] 已打包单文件便携版: {PORTABLE_OUT} ({size_kb:.1f} KB，无外部依赖，可直接微信发送双击打开)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
