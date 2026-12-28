# AGENTS.md — 纳指/标普 QDII 看板

场内跨境 ETF/LOF 实时溢价率、场外 QDII 额度、纳指100/标普500 估值分位。纯前端单文件看板 + 份额抓取工具 + 自动化测试。
线上：<https://singhualee.github.io/ndx-spx-qdii-dashboard/>（仓库 `Singhualee/ndx-spx-qdii-dashboard`，GitHub Pages 自动部署）。

## 怎么跑

- 看页面：浏览器直接打开 `site/index.html`；电脑要看完整数据双击根目录 `start_page.bat` 或跑 `python tools/serve.py` → <http://127.0.0.1:8765/>（桌面 UA 直连东财被拒 `ErrCode 61136403`，脚本走 `/em` 代理）。
- 更新份额：`python tools/fetch_shares.py` → 写 `site/shares.js`（仅标准库）。
- 测试：`node tests/run_tests.mjs`（145 项，需 Node 22+ 与本机 Edge）；`python tests/test_fetch_shares.py`（13 项）。

## 技术栈与约定

- `site/index.html` 单文件：内联 CSS/JS，无第三方库、无构建、无后端；`<script id="calc-core">` 暴露 `window.__calc`，测试用 Node `vm` 抽出做纯函数断言。
- 改 DOM id / 文案 / 列定义时，同步改 `tests/run_tests.mjs` 选择器与静态断言；改口径同步 `docs/需求规格说明书.md`，每轮改动追加 `docs/修复说明.md`、`tests/测试用例.md`。
- 目录：`site/`（Pages 发布源）、`tools/`（Python 工具）、`tests/`（含 `测试用例.md`）、`docs/`。
- 推送：远端 SSH `git@github.com:Singhualee/ndx-spx-qdii-dashboard.git`。本机 gitdir 在 `C:/Users/PC/AppData/Local/repos/ndx-spx-qdii-dashboard.git`，`.git` 是指针文件——本机 `git push` 要求 gitdir 物理位于 `%LOCALAPPDATA%`，勿改成目录联接或 HTTPS。
- 不要用 `git credential fill` 取 GitHub token：会尝试 HTTPS 刷新，被重置并弹浏览器登录窗。

## 当前状态与注意

- 测试 145/145 通过；Pages 由 `.github/workflows/pages.yml` 在 `site/**` 或工作流文件变更时触发（空提交不触发），工作流 `GITHUB_TOKEN` 无权首次创建 Pages 站点，已在仓库 Settings 启用。
- 桌面浏览器直连东财被拒时顶部出现黄色警告条，净值/区间收益/额度等列会缺值——已知限制，不是 bug。
- `source/`（原页面对照快照）、`.workbuddy/` 不入库。
