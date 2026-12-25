"""轻膳守卫 · FitMeal Guard 本地静态资源与 OpenAI 兼容 API 安全转发代理。

特点：
- 仅使用 Python 标准库，零第三方依赖；
- 自动读取项目根目录 `.env` 中的 DEEPSEEK_API_KEY / OPENAI_API_KEY / API_KEY；
- 解决浏览器直接调用大模型 API 的 CORS 跨域问题，且绝不把服务端明文 Key 返回给前端；
- 支持 `--self-test` 自检静态服务、`/api/config` 脱敏与缺 Key 错误处理。

运行：
    python d:\\Antigravity-workspace\\fatloss-assistant\\web\\server.py
    python d:\\Antigravity-workspace\\fatloss-assistant\\web\\server.py --port 8787
    python d:\\Antigravity-workspace\\fatloss-assistant\\web\\server.py --self-test
"""

from __future__ import annotations

import argparse
import functools
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WEB_DIR = Path(__file__).resolve().parent
BASE_DIR = WEB_DIR.parent
ENV_PATH = BASE_DIR / ".env"

DEFAULT_BASE_URL = "https://api.deepseek.com/v1"
DEFAULT_MODEL = "deepseek-chat"


def load_dotenv(env_path: Path = ENV_PATH) -> dict[str, str]:
    loaded: dict[str, str] = {}
    if not env_path.exists():
        return loaded
    for raw_line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val
            loaded[key] = val
    return loaded


def get_server_api_key() -> str:
    for name in ("DEEPSEEK_API_KEY", "OPENAI_API_KEY", "API_KEY"):
        val = os.environ.get(name, "").strip()
        if val and not val.startswith("sk-请替换"):
            return val
    return ""


def get_default_base_url() -> str:
    return (os.environ.get("API_BASE_URL") or DEFAULT_BASE_URL).strip()


def get_default_model() -> str:
    return (os.environ.get("API_MODEL") or DEFAULT_MODEL).strip()


def format_http_error(status: int, raw_body: str) -> str:
    hints = {
        401: "API Key 无效或未授权，请检查 .env 或弹窗里的 Key。",
        402: "账户余额不足，请检查对应模型平台额度。",
        404: "接口地址不存在，请检查 Base URL（通常以 /v1 结尾）。",
        429: "请求过于频繁或触发限流，请稍后再试。",
    }
    base_hint = hints.get(status, f"上游 API 返回 HTTP {status}")
    snippet = ""
    try:
        parsed = json.loads(raw_body)
        err = parsed.get("error")
        if isinstance(err, dict) and err.get("message"):
            snippet = str(err["message"])[:160]
        elif isinstance(err, str):
            snippet = err[:160]
    except Exception:
        snippet = raw_body.strip()[:160]
    return f"{base_hint}（{snippet}）" if snippet else base_hint


class FitMealHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        if getattr(self.server, "quiet", False):
            return
        super().log_message(format, *args)

    def _send_json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path == "/api/config":
            self._send_json(
                200,
                {
                    "proxyAvailable": True,
                    "serverKeyConfigured": bool(get_server_api_key()),
                    "baseUrl": get_default_base_url(),
                    "model": get_default_model(),
                },
            )
            return
        if path == "/":
            self.path = "/index.html"
        super().do_GET()

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if path != "/api/chat":
            self._send_json(404, {"ok": False, "error": "未知接口"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            req_data = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            self._send_json(400, {"ok": False, "error": f"请求 JSON 解析失败：{exc}"})
            return

        messages = req_data.get("messages")
        if not isinstance(messages, list) or not messages:
            self._send_json(400, {"ok": False, "error": "缺少有效的 messages 数组"})
            return

        api_key = str(req_data.get("apiKey") or "").strip() or get_server_api_key()
        if not api_key:
            self._send_json(
                400,
                {
                    "ok": False,
                    "error": "未配置 API Key，请在项目根目录 .env 填入 DEEPSEEK_API_KEY 或在网页 API 设置中输入",
                },
            )
            return

        base_url = str(req_data.get("baseUrl") or "").strip() or get_default_base_url()
        model = str(req_data.get("model") or "").strip() or get_default_model()
        temperature = req_data.get("temperature", 0.2)
        max_tokens = req_data.get("max_tokens", 512)

        upstream_url = base_url.rstrip("/") + "/chat/completions"
        upstream_payload = {
            "model": model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        body = json.dumps(upstream_payload, ensure_ascii=False).encode("utf-8")
        upstream_req = urllib.request.Request(
            upstream_url,
            data=body,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
            },
            method="POST",
        )

        t0 = time.perf_counter()
        try:
            with urllib.request.urlopen(upstream_req, timeout=45) as resp:
                resp_raw = resp.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            err_raw = exc.read().decode("utf-8", errors="ignore")
            status = exc.code if 400 <= exc.code < 600 else 502
            self._send_json(status, {"ok": False, "error": format_http_error(exc.code, err_raw)})
            return
        except urllib.error.URLError as exc:
            self._send_json(502, {"ok": False, "error": f"无法连接上游 API（{exc.reason}），请检查网络或 Base URL。"})
            return
        except TimeoutError:
            self._send_json(504, {"ok": False, "error": "上游 API 响应超时，请稍后重试。"})
            return
        except Exception as exc:
            self._send_json(502, {"ok": False, "error": f"代理转发异常：{exc}"})
            return

        latency_ms = max(1, round((time.perf_counter() - t0) * 1000))
        try:
            parsed = json.loads(resp_raw)
            content = parsed["choices"][0]["message"]["content"]
            usage = parsed.get("usage")
            used_model = parsed.get("model") or model
        except Exception as exc:
            self._send_json(502, {"ok": False, "error": f"上游返回格式异常：{exc}"})
            return

        self._send_json(
            200,
            {
                "ok": True,
                "content": content,
                "model": used_model,
                "latencyMs": latency_ms,
                "usage": usage,
            },
        )


def make_server(host: str, port: int, quiet: bool = False) -> ThreadingHTTPServer:
    handler = functools.partial(FitMealHandler, directory=str(WEB_DIR))
    srv = ThreadingHTTPServer((host, port), handler)
    srv.quiet = quiet
    return srv


def run_self_test() -> int:
    # 临时剥离环境 Key，确保缺 Key 400 断言可复现
    saved_env = {k: os.environ.pop(k) for k in ("DEEPSEEK_API_KEY", "OPENAI_API_KEY", "API_KEY") if k in os.environ}
    srv = make_server("127.0.0.1", 0, quiet=True)
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        base = f"http://127.0.0.1:{port}"

        # 1. GET /
        with urllib.request.urlopen(f"{base}/", timeout=5) as r:
            html = r.read().decode("utf-8")
            assert r.status == 200 and "FitMeal Guard" in html, "首页返回异常"
        print("  [PASS] GET / 返回 200 且包含 FitMeal Guard")

        # 2. GET /api/config（不得泄露明文 Key）
        with urllib.request.urlopen(f"{base}/api/config", timeout=5) as r:
            cfg = json.loads(r.read().decode("utf-8"))
            assert r.status == 200 and cfg.get("proxyAvailable") is True, "config 异常"
            assert "apiKey" not in cfg and "DEEPSEEK_API_KEY" not in cfg, "config 泄露敏感字段"
            assert cfg.get("serverKeyConfigured") is False, "剥离环境 Key 后应为 False"
        print("  [PASS] GET /api/config 返回脱敏配置且无敏感字段泄露")

        # 3. POST /api/chat 缺 Key 应返回 400 可读提示
        req = urllib.request.Request(
            f"{base}/api/chat",
            data=json.dumps({"messages": [{"role": "user", "content": "hi"}]}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        got_400 = False
        try:
            urllib.request.urlopen(req, timeout=5)
        except urllib.error.HTTPError as exc:
            body = json.loads(exc.read().decode("utf-8"))
            assert exc.code == 400 and body.get("ok") is False and "DEEPSEEK_API_KEY" in body.get("error", "")
            got_400 = True
        assert got_400, "缺 Key 时应返回 HTTP 400"
        print("  [PASS] POST /api/chat 缺 Key 时返回 HTTP 400 与可读 JSON 提示")

        print("[PASS] server.py --self-test 全部通过")
        return 0
    finally:
        srv.shutdown()
        srv.server_close()
        os.environ.update(saved_env)


def main() -> int:
    parser = argparse.ArgumentParser(description="轻膳守卫本地静态服务与 OpenAI 兼容 API 代理")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（默认 127.0.0.1）")
    parser.add_argument("--port", type=int, default=8787, help="监听端口（默认 8787）")
    parser.add_argument("--self-test", action="store_true", help="运行本地自检测试")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test()

    loaded = load_dotenv(ENV_PATH)
    has_key = bool(get_server_api_key())
    srv = make_server(args.host, args.port)
    print(f"轻膳守卫本地服务已启动: http://{args.host}:{args.port}")
    print(f"  - .env 读取: {'已加载 ' + str(len(loaded)) + ' 项' if loaded else '未发现或已由环境变量覆盖'}")
    print(f"  - 服务端 API Key: {'已就绪（仅服务端使用，不下发浏览器）' if has_key else '未配置（可在 .env 填入或在网页 API 设置中输入）'}")
    print(f"  - 默认上游: {get_default_base_url()} / {get_default_model()}")
    print("按 Ctrl+C 停止服务。")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止。")
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
