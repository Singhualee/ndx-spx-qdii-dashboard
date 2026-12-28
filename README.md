# 纳指/标普 QDII 看板

> 场内跨境 ETF / LOF 实时溢价率、场外 QDII 限购额度、纳指100 / 标普500 估值分位，一页看全。
> 纯前端单文件（内联 CSS/JS，无第三方库、无构建、无后端），谁也不用注册登录。

**在线访问**：<https://singhualee.github.io/ndx-spx-qdii-dashboard/>

---

## 功能

底部 5 个板块，全部数据浏览器直连公开接口，不经过任何中间服务器。

| 板块 | 内容 |
|---|---|
| **主表** | 20 支跨境基金：现价、涨跌幅、IOPV 溢价率、**实时溢价率**（含期货修正状态）、成交额、管托费、新增份额、份额、近1周～近10年区间收益、高点回撤。支持分类筛选、列头排序、自选 |
| **排行** | 全市场场内基金（ETF / LOF / 封闭式）按实时溢价率等排序，懒加载 |
| **套利** | 全部场内 LOF 实时溢价率、申购限额、银河申购费估算 |
| **额度** | 纳指 / 标普500 场外 QDII 每日限购额度表，7 列均可排序，名称含「联接」的标红提示 |
| **估值** | 纳斯达克100 / 标普500 / VIX 三张交互曲线：点位 + 远期 PE(TTM)、历史分位、VIX 30 极度恐慌红线；悬停/触摸显示当日明细；三卡区间（近1年/3年/5年/10年）各自独立，默认近3年 |

**口径要点**

- 实时溢价率 = `现价 ÷ (IOPV × (1 + 期货修正)) − 1`；期货修正用 NQ/ES/YM 分钟线，按**净值日**对齐，休市不重复计入；再按正负用买一/卖一复算。
- 区间收益不再取第三方“阶段涨幅”，改为拉全量历史净值后按**累计净值**自行计算，含今年以来与高点回撤（最新 ÷ 历史最高 − 1）。
- 新增份额双源：`site/shares.js`（交易所每日份额，B 源）或浏览器本地观察记录（C 源），无数据时明确显示「—」或状态字，不编造。
- 估值分位：整段日频时保留日频点，含周/月频历史时按自然月最后一个点等权（避免日频段主导样本）。
- 顶部「份额：MM-DD 获取」显示的是**你上次打开并成功获取份额的日期**。
- 排序、筛选、当前页、估值三卡区间、额度分组等设置保存在 `localStorage`（键前缀 `nzclean_`），刷新后保持。

## 数据来源

| 用途 | 来源 |
|---|---|
| 指数 / ETF / LOF 行情、IOPV、买卖一、汇率 | 腾讯行情 `qt.gtimg.cn` |
| 历史净值、持仓、排名、基金基本信息 | 天天基金 `fundmobapi.eastmoney.com/FundMNewApi/` |
| 纳指 / 标普 / 道指期货分钟线 | 新浪期货 JSONP |
| 纳指100 / 标普500 远期 PE、VIX、指数点位 | [historyofmarket.com](https://historyofmarket.com)（数据以 CC BY 4.0 授权，本页仅引用并署名） |
| ETF 每日份额 | 上交所 / 深交所，由 `tools/fetch_shares.py` 抓取生成 `site/shares.js` |

## 本地使用

- **最简单**：直接用浏览器打开 `site/index.html`（手机把整个 `site/` 目录传过去即可）。
- **电脑推荐**：

  ```bash
  python tools/serve.py          # 打开 http://127.0.0.1:8765/
  ```

  Windows 也可双击项目根目录的 `start_page.bat`（等价于上一条命令）。桌面 Chrome/Edge 直连天天基金接口会被按 UA 拒绝（`ErrCode 61136403`），本脚本会把 `/em/*` 用手机 UA 代理，页面检测到 localhost 自动改走代理。
- **更新份额数据**：

  ```bash
  python tools/fetch_shares.py   # 或双击 tools/fetch_shares.bat
  ```

  仅依赖 Python 3 标准库；失败不写半截文件。

## 目录结构

```
start_page.bat  Windows 双击启动本地预览服务（调用 tools/serve.py）
site/
  index.html      单文件应用（内联 CSS/JS）
  shares.js       ETF 每日份额数据（B 源）
tools/
  fetch_shares.py 抓取上交所/深交所份额 → shares.js
  fetch_shares.bat  Windows 双击更新份额
  serve.py        本地预览 + 天天基金手机 UA 代理
tests/
  run_tests.mjs   总入口：算法层 + 静态检查 + 无头 Edge 浏览器实测（145 项）
  test_fetch_shares.py  fetch_shares 单元测试（13 项）
  fixtures/       行情快照
  测试用例.md     用例说明与执行记录
docs/
  需求规格说明书.md   口径、接口、验收用例
  修复说明.md         每轮改动与实测记录
.github/workflows/pages.yml  推送 site/ 到 GitHub Pages
AGENTS.md        给下次会话/接手者的最小规则文件
```

## 测试

```bash
node tests/run_tests.mjs          # 需要 Node 22+ 与本机 Edge；共 145 项
python tests/test_fetch_shares.py # 13 项，仅标准库
```

用例覆盖：期货修正、溢价率、区间收益、份额解析等纯算法断言；源码静态检查（20 列、表头冻结、说明分页等）；无头 Edge 下 360px 手机视口全流程（5 板块、排序、懒加载、断网、localStorage 禁用、设置持久化）。

## 部署

仓库已配置 GitHub Actions（`.github/workflows/pages.yml`）：`main` 分支 `site/` 有变更时自动部署到 GitHub Pages，也可在 Actions 页手动触发。

## 已知限制

- 桌面浏览器**直连**天天基金接口可能返回 `ErrCode 61136403`，请用 `tools/serve.py` 或手机打开。
- `site/shares.js` 是静态文件，份额数据以生成时间为准；要看最新可本地重跑 `fetch_shares.py`。
- GitHub Pages 在中国大陆访问可能不稳定。
- 所有数据来自第三方公开接口，可能延迟、中断或调整口径；本工具仅作个人研究参考，**不构成任何投资建议**。
