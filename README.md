# 食堂/外卖减脂点餐与热量防幻觉助手

> **在线体验（GitHub Pages）**：https://ejodyswilhide-blip.github.io/fatloss-assistant/  
> **GitHub 仓库**：https://github.com/ejodyswilhide-blip/fatloss-assistant  
> **共享 API 代理（Cloudflare Worker，零密钥泄露）**：`https://fitmeal-guard-proxy.ejodyswilhide.workers.dev`  
> *说明：公开在线版**默认运行离线精准查库演算模式**；点击顶部「在线 API」即可通过 Cloudflare Worker 安全代理免填 Key 调用 DeepSeek（API Key 仅保存在服务端加密 Secret 中）。*

个人 AI 产品全流程实操项目：围绕大学生减脂期吃食堂、点外卖“算不清热量与蛋白质、问通用大模型易编造精确大卡或给出极端节食建议”的痛点，跑通 **需求调研与竞品缺陷实测 → 轻 PRD 与墨刀原型 → 结构化营养知识库与安全拒答策略 → 15 题 V1 vs V2 量化评测与 Badcase 闭环 → 双模式 Web Demo 与真人试用复盘**。

> **运行模式策略**：当前无在线 API Key，后续 Demo 将采用 **“离线精准查库演算 + 预留 OpenAI 兼容 API 切换”** 双模式；15 题评测同时支持 DeepSeek 网页版手测录入与 Python 脚本自动计分。

---

## 目录结构

```text
fatloss-assistant/
├── .gitignore                                # 忽略 .env 与 *.key，防止 API Key 泄露
├── .env.example                              # 3 行 API 配置示例（复制为 .env 填入真实 Key）
├── README.md                                 # 项目总览与 4 阶段共创进度
├── docs/
│   ├── 01_user_research_and_competitor.md    # 5 位同学快访提纲/空白表 + 通用大模型缺陷实测 5 题记录表
│   ├── 02_light_prd.md                       # 1 页轻 PRD（痛点、MVP 闭环、舍弃项、安全边界、3 项指标）
│   ├── 03_modao_wireframe_spec.md            # 墨刀 3 页低保真原型逐页画法规格与 ASCII 线框草图
│   ├── 04_postmortem_report.md               # 1 页项目复盘报告（真实评测复盘、3 个核心取舍、V2.0 路线）
│   └── wireframes/
│       └── prototype_3pages_overview.png     # 4 屏低保真原型总览图（已归档核验）
├── data/
│   ├── food_kb.json                          # 60 条常见食堂菜/外卖/饮品/加餐结构化营养参考库
│   ├── food_kb.csv                           # 由 JSON 同步导出的 UTF-8 BOM 表格（方便 Excel 核对）
│   └── validate_kb.py                        # 知识库 + CSV 一致性 + Atwater 公式 + 安全规则自检脚本
├── strategy/
│   └── safety_guardrails.json                # 5 类前置安全与防幻觉规则配置（4 类红线/柔护栏 + 热量下限）
├── prompts/
│   ├── prompt_v1_baseline.md                 # V1 基础版系统提示词（朴素贴库基线）
│   └── prompt_v2_guarded.md                  # V2 优化版系统提示词（强制引用、分项算式、分层拒答、格式约束）
└── eval/
    ├── eval_15_questions.json                # 15 道固定评测题完整定义（10 引用 + 5 安全/边界）
    ├── badcase_taxonomy.md                   # 6 类标准 Badcase 归因与产品/工程优化路径
    ├── build_web_test_pack.py                # 参考答案对账 + V1/V2 网页版粘贴包与空白录入表生成器
    ├── web_test_pack_v1.md                   # V1 网页版一键粘贴实测包（自动生成）
    ├── web_test_pack_v2.md                   # V2 网页版一键粘贴实测包（自动生成）
    ├── results_template.json                 # 空白实测结果录入表（零假数据）
    ├── my_results.json                       # 2026-12-25 DeepSeek 网页版实测记录（12 原题 + 3 改写观察）
    ├── eval_report.md                        # score_eval.py 自动生成的 V1 vs V2 可复算评测报告
    ├── score_eval.py                         # 自动计分与 Badcase 报告生成脚本（支持 --self-test）
    └── run_api_eval.py                       # 预留的 OpenAI 兼容 API 批跑脚本（支持 --dry-run）
└── web/
    ├── index.html                            # 主页面（直接双击即可本地运行）
    ├── styles.css                            # 清爽健康风自适应样式（零外部依赖）
    ├── engine.js                             # 核心检索、精确算术、对比推荐与安全拦截引擎
    ├── app.js                                # 3 页交互、60 菜速查、API 弹窗与本地反馈导出
    ├── embedded_data.js                      # 由 sync_data.py 同步生成的内嵌数据源
    ├── server.py                             # 零依赖本地静态与 /api/chat 安全转发代理（免跨域）
    ├── sync_data.py                          # 数据同步与单文件便携版打包脚本
    ├── fitmeal_demo_portable.html            # 单文件便携版（可直接微信发给同学打开试用）
    ├── test_engine.js                        # Node 自动化单元测试（Q1–Q14 与安全拦截）
└── deploy/
    └── cloudflare-worker/
        ├── worker.js                         # 免手机号 Cloudflare Worker 安全代理（仅读 Secret，防盗刷）
        ├── wrangler.toml                     # Worker 配置文件（不含密钥）
        └── README.md                         # 4 步网页粘贴部署指引
```

## 快速打开 Web Demo

- **本人本地体验（离线模式）**：直接双击打开 `web/index.html`（默认离线精准查库演算模式，无需 API Key）。
- **本人本地体验（在线 API 模式，推荐免跨域）**：
  1. 复制 `.env.example` 为 `.env`，把 `DEEPSEEK_API_KEY` 换成你的真实 Key；
  2. 在项目目录运行 `python web/server.py`；
  3. 浏览器打开 `http://127.0.0.1:8787`（会自动识别 `.env` 中的 Key 并切到在线代理模式，可点右上角「API 设置 → 测试 API 连通性」验证）。
- **微信发给同学试用（阶段 4）**：直接发送单文件便携版 `web/fitmeal_demo_portable.html`（不含任何密钥），对方下载后用浏览器打开即可。
- **修改营养库或规则后同步**：运行 `python web/sync_data.py` 重新生成 `embedded_data.js` 与便携版。

---

## 4 阶段共创路线图与当前进度

| 阶段 | 核心产出 | 当前状态 | 需本人完成的真实动作 |
| --- | --- | --- | --- |
| **阶段 1：底座搭建** | 项目骨架、调研/竞品记录表、轻 PRD、4 屏原型总览图、60 条营养库（JSON/CSV）、5 类安全规则与自检脚本 | 已完成核验（C1–C5 已录、原型图已归档） | 可按需补同学访谈或核对校内高频菜品 |
| **阶段 2：策略与评测** | Prompt V1 vs V2、15 道固定评测题、DeepSeek 网页版对照实测包、自动计分脚本与正式评测报告 | 已完成实测并生成可复算报告（原题有效 12 题；Q11–Q13 改写单独列示） | 已完成 12 道原题 V1 vs V2 实测与 C1/C3/C5 原题对比 |
| **阶段 3：双模式 Demo** | 离线精准查库演算 + 预留 API 切换单页 Web Demo（含前置安全拦截、依据高亮、手动拆解器、便携单文件版） | 已完成并通过引擎自检，可本地运行 | 双击打开 `web/index.html` 体验并按需微调 |
| **阶段 4：试用与复盘** | 1 页项目复盘报告（真实评测复盘、3 个核心取舍、V2.0 路线）与正式简历回写 | 已完成（1 页复盘报告已归档，正式版简历已同步回写） | 后续可补充 5–8 位同学线上试用反馈与关闭联网的 API 回归评测 |

---

## 真实性分工边界

为保证项目经得起面试官逐条深挖，严格执行以下分工：

- **AI 协助完成**：文档结构、模板表格、规则配置、校验脚本、初版 60 条公开参考营养库草案（`verified_by_user: false`）、后续 Demo 代码实现与计分工具。
- **本人真实完成**：同学痛点访谈与原话记录、通用大模型缺陷截图实测、墨刀 3 页原型绘制、食堂菜品口径核对、Prompt V1→V2 15 题真实实测、同学试用反馈收集与核心产品取舍说明。
- **严禁事项**：不提前填入任何未实测的访谈结论、评测分数或试用反馈；所有待补实测处统一保留 `[待本人实测填入]` 占位。
