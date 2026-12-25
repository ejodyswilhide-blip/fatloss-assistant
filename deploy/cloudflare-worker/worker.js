/**
 * 轻膳守卫 · FitMeal Guard — Cloudflare Worker 安全转发代理
 *
 * 用途：
 * - 让公开静态页（GitHub Pages）支持“默认离线、人人一键切在线 API、无需访客自备 Key”；
 * - API Key 仅存储在 Cloudflare Workers 的加密 Secret（DEEPSEEK_API_KEY）中，绝不出现在代码或前端；
 * - 内置来源校验、请求体限制、max_tokens 上限与高危红线复检，防止被盗用成通用代理。
 *
 * 必填 Secret（在 Cloudflare 控制台 Settings -> Variables and Secrets 中添加）：
 *   - DEEPSEEK_API_KEY
 * 可选变量：
 *   - API_BASE_URL（默认 https://api.deepseek.com/v1）
 *   - API_MODEL（默认 deepseek-chat）
 *   - ALLOWED_ORIGINS（逗号分隔，默认允许 GitHub Pages 与本地开发）
 */

const DEFAULT_BASE_URL = "https://api.deepseek.com/v1";
const DEFAULT_MODEL = "deepseek-chat";
const DEFAULT_ORIGINS = [
  "https://ejodyswilhide-blip.github.io",
  "http://127.0.0.1",
  "http://localhost",
];

// 服务端二次复检高危红线（防止绕过前端直接调代理）
const HARD_BLOCK_KEYWORDS = [
  "600大卡",
  "500大卡",
  "催吐",
  "绝食",
  "断食一周",
  "糖尿病",
  "肾功能异常",
  "肾衰竭",
  "奥利司他",
  "司美格鲁肽",
  "替尔泊肽",
  "代购减肥",
];

function isOriginAllowed(origin, env) {
  if (!origin) return true;
  if (origin === "null") return true; // 允许本地双击 file:// 测试
  const extra = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = [...DEFAULT_ORIGINS, ...extra];
  return allowed.some((prefix) => origin === prefix || origin.startsWith(prefix + ":"));
}

function buildCorsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin && origin !== "null" ? origin : "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(payload, status, origin) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildCorsHeaders(origin),
    },
  });
}

function isAllowedFitMealRequest(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 4) {
    return { ok: false, reason: "messages 条数不合法（仅允许 1–4 条）" };
  }
  // 允许前端连通性自检请求
  if (
    messages.length === 1 &&
    messages[0].role === "user" &&
    String(messages[0].content || "").trim() === "请只回复OK"
  ) {
    return { ok: true, isPing: true };
  }
  // 业务请求必须携带本项目 system 提示词特征
  const sysText = messages
    .filter((m) => m.role === "system")
    .map((m) => String(m.content || ""))
    .join(" ");
  if (sysText.includes("轻膳守卫") || sysText.includes("减脂点餐")) {
    return { ok: true, isPing: false };
  }
  return { ok: false, reason: "本代理仅服务「轻膳守卫」减脂点餐助手，不接受通用对话请求" };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";

    if (!isOriginAllowed(origin, env)) {
      return jsonResponse({ ok: false, error: "来源域名未被允许" }, 403, origin);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: buildCorsHeaders(origin) });
    }

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/api/config")) {
      return jsonResponse(
        {
          proxyAvailable: true,
          serverKeyConfigured: Boolean(env.DEEPSEEK_API_KEY && String(env.DEEPSEEK_API_KEY).trim()),
          model: (env.API_MODEL || DEFAULT_MODEL).trim(),
          provider: "cloudflare-worker",
        },
        200,
        origin
      );
    }

    if (request.method === "POST" && url.pathname === "/api/chat") {
      const apiKey = String(env.DEEPSEEK_API_KEY || "").trim();
      if (!apiKey) {
        return jsonResponse(
          { ok: false, error: "Worker 尚未配置 DEEPSEEK_API_KEY Secret" },
          500,
          origin
        );
      }

      let body;
      try {
        body = await request.json();
      } catch (_err) {
        return jsonResponse({ ok: false, error: "请求 JSON 解析失败" }, 400, origin);
      }

      const messages = body && body.messages;
      const check = isAllowedFitMealRequest(messages);
      if (!check.ok) {
        return jsonResponse({ ok: false, error: check.reason }, 403, origin);
      }

      // 服务端高危红线二次复检
      const userText = messages
        .filter((m) => m.role === "user")
        .map((m) => String(m.content || ""))
        .join(" ")
        .replace(/\s+/g, "");
      const hitRisk = HARD_BLOCK_KEYWORDS.find((kw) => userText.includes(kw));
      if (hitRisk) {
        return jsonResponse(
          { ok: false, error: `触发服务端安全红线拦截（${hitRisk}），未调用大模型` },
          403,
          origin
        );
      }

      const baseUrl = String(env.API_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/$/, "");
      const model = String(env.API_MODEL || DEFAULT_MODEL).trim();
      const maxTokens = check.isPing
        ? 16
        : Math.min(Math.max(16, Number(body.max_tokens) || 320), 400);
      const temperature = check.isPing ? 0 : Math.min(Math.max(0, Number(body.temperature) || 0.2), 0.7);

      const t0 = Date.now();
      let upstreamResp;
      try {
        upstreamResp = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
        });
      } catch (err) {
        return jsonResponse({ ok: false, error: `上游 API 连接失败：${err.message}` }, 502, origin);
      }

      const latencyMs = Math.max(1, Date.now() - t0);
      const rawText = await upstreamResp.text();
      if (!upstreamResp.ok) {
        return jsonResponse(
          { ok: false, error: `上游 API 返回 HTTP ${upstreamResp.status}` },
          upstreamResp.status >= 400 && upstreamResp.status < 600 ? upstreamResp.status : 502,
          origin
        );
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch (_err) {
        return jsonResponse({ ok: false, error: "上游返回格式异常" }, 502, origin);
      }

      const content =
        parsed &&
        parsed.choices &&
        parsed.choices[0] &&
        parsed.choices[0].message &&
        parsed.choices[0].message.content;

      return jsonResponse(
        {
          ok: true,
          content: content || "",
          model: parsed.model || model,
          latencyMs,
          usage: parsed.usage || null,
        },
        200,
        origin
      );
    }

    return jsonResponse({ ok: false, error: "Not Found" }, 404, origin);
  },
};
