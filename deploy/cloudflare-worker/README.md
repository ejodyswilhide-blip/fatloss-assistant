# Cloudflare Workers 免手机号代理部署（60 秒完成）

本目录用于把你的 `DEEPSEEK_API_KEY` **安全存放在 Cloudflare 加密 Secret 中**，配合现有 GitHub Pages 在线版，实现：

- **默认离线精准查库演算模式**；
- **所有人手机打开都能一键切到在线 API 模式，无需访客自己填 Key**；
- **明文 Key 永不进入 GitHub、前端 JS 或浏览器**。

## 网页端 4 步部署（无需手机号、无需命令行）

1. 用邮箱注册/登录 [dash.cloudflare.com](https://dash.cloudflare.com/)。
2. 左侧进入 **Workers & Pages → Create → Create Worker**，随便起个名字（如 `fitmeal-guard-proxy`），点 **Deploy**。
3. 点右上角 **Edit code**，全选替换为本目录 [`worker.js`](worker.js) 的完整内容，点 **Deploy**。
4. 返回该 Worker 的 **Settings → Variables and Secrets → Add**：
   - Type 选 **Secret**；
   - Variable name 填 **`DEEPSEEK_API_KEY`**；
   - Value 填你的 DeepSeek API Key；
   - 点 **Save / Deploy**。

完成后，把 Cloudflare 给你的公开地址（形如 `https://fitmeal-guard-proxy.xxx.workers.dev`）填入 `web/app.js` 顶部的 `DEFAULT_PROXY_URL`（不含任何密钥！）并重新推送 `gh-pages` 即可生效。

> **安全说明**：`worker.js` 已内置 CORS 来源限制、仅放行「轻膳守卫」请求、`max_tokens <= 400` 限流与服务端高危红线复检。若后续担心用量超支，可在 DeepSeek 控制台随时设置消费限额。
