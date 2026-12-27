// 纳指/标普 QDII 看板自动化测试
// 运行：node tests/run_tests.mjs
// 覆盖：U-01～U-15（U-01~07/PM 算法、U-08 份额 B/C、U-09/13/14 静态检查、
//       U-10/11/15 浏览器实测、U-12 份额工具）+ 补充边界用例。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const INDEX = path.join(SITE, 'index.html');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const results = [];
function check(id, name, cond, detail) {
  const ok = !!cond;
  results.push({ id, name, ok, detail: ok ? '' : (detail == null ? '' : String(detail)) });
  console.log((ok ? 'PASS' : 'FAIL') + ' [' + id + '] ' + name + (ok || detail == null ? '' : '  => ' + String(detail).slice(0, 600)));
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function approx(a, b, eps = 1e-7) { return typeof a === 'number' && isFinite(a) && Math.abs(a - b) <= eps; }
const toUrl = p => 'file:///' + p.replace(/\\/g, '/').split('/').map(s => encodeURIComponent(s)).join('/').replace(/%3A/, ':');
const FILE_URL = toUrl(INDEX);

const html = fs.readFileSync(INDEX, 'utf8');

/* =====================================================================
 * 一、算法层 U-01 ~ U-07（从 index.html 抽取 calc-core，vm 中执行）
 * ===================================================================== */
let C = null;
try {
  const m = html.match(/<script id="calc-core">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('未找到 <script id="calc-core">');
  const ctx = { window: {}, console };
  vm.createContext(ctx);
  vm.runInContext(m[1], ctx);
  C = ctx.window.__calc;
  check('U-00', 'index.html 暴露 window.__calc', !!C && typeof C.futNavVal === 'function');
} catch (e) {
  check('U-00', 'index.html 暴露 window.__calc', false, e.message);
}

if (C) {
  const P = (s, px) => ({ ts: C.parseBJT(s), px });
  const NOW = C.parseBJT('2026-12-27 12:00:00');
  // 把 [start,end] 时段按 ≤stepMin 分钟线性加密（同一交易时段内相邻点间隔必须 ≤45 分钟，
  // 否则按 GAP_MS 会被误切成多段；只有时段之间才留 >45 分钟的休市缺口）
  const seg = (startStr, endStr, p0, p1, stepMin = 20) => {
    const t0 = C.parseBJT(startStr), t1 = C.parseBJT(endStr);
    const n = Math.max(1, Math.ceil((t1 - t0) / (stepMin * 60000)));
    const out = [];
    for (let i = 0; i <= n; i++) out.push({ ts: Math.round(t0 + (t1 - t0) * i / n), px: p0 + (p1 - p0) * i / n });
    out[out.length - 1].px = p1;
    return out;
  };
  // 实测 NQ 分钟线固定快照（2026-12-27 抓取，1155 点单段）
  const NQ_FIX = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'nq_2026-12-24.json'), 'utf8'));
  const pts01 = NQ_FIX.pts.map(p => ({ ts: p[0], px: p[1] }));

  try {
    // U-01 圣诞休市：实测 1155 点单段，D 段就是最后一段 → 0；513100 实时溢价率 20.33%
    check('U-01-0', '固定快照为实测 1155 点单段（12-24 07:00 28142.50 → 12-25 02:14 28262.23）',
      pts01.length === 1155 && pts01[0].ts === C.parseBJT('2026-12-24 07:00:00') && pts01[0].px === 28142.5 && pts01[pts01.length - 1].ts === C.parseBJT('2026-12-25 02:14:00') && pts01[pts01.length - 1].px === 28262.23,
      pts01.length + ' ' + JSON.stringify([pts01[0], pts01[pts01.length - 1]]));
    const v01 = C.futNavVal('NQ', '2026-12-24', pts01, NOW);
    check('U-01a', '实测 NQ 单段 12-24 07:00→12-25 02:14，D=12-24 → futNavVal = 0', v01 === 0, 'got=' + v01);
    check('U-01b', 'U-01 状态 = flat', C.futNavState('NQ', '2026-12-24', pts01, NOW) === 'flat', C.futNavState('NQ', '2026-12-24', pts01, NOW));
    const prem01 = C.livePrem(2.249, 1.8691, 2.249, 2.250, v01);
    check('U-01c', '513100 固定报价（2.249 / IOPV 1.8691 / 买一 2.249）实时溢价率 = 20.33%',
      approx(C.fmtPct(prem01) === '20.33%' ? 0.2033 : 0, 0.2033) && C.fmtPct(prem01) === '20.33%', C.fmtPct(prem01));
    const cat01 = C.futNavCat('ndx', '2026-12-24', { NQ: pts01 }, NOW);
    check('U-01d', 'futNavCat(ndx) → {state:flat, adj:0}', cat01.state === 'flat' && cat01.adj === 0, JSON.stringify(cat01));
    const lab01 = C.stateLabel(cat01.state, cat01.adj);
    check('U-01e', 'flat 状态小字 = 休市·未修正（浅黄底类 st-flat）', lab01.text === '休市·未修正' && lab01.cls === 'st-flat', JSON.stringify(lab01));
    check('U-01f', '解析北京时间：12-24 07:00 的北京日期 = 2026-12-24', C.bjDateStr(C.parseBJT('2026-12-24 07:00:00')) === '2026-12-24', C.bjDateStr(C.parseBJT('2026-12-24 07:00:00')));
  } catch (e) { check('U-01', 'U-01 执行', false, e.stack); }

  try {
    // U-02 窗口已滚掉 D 段：只有新段 12-26 07:00 起（同一时段内加密，相邻点 ≤20 分钟）
    const pts02 = seg('2026-12-26 07:00:00', '2026-12-26 09:30:00', 28262.23, 28400);
    const v02 = C.futNavVal('NQ', '2026-12-23', pts02, NOW);
    check('U-02a', 'D=12-23，仅新段 12-26（首 28262.23 → 末 28400）→ +0.49%', approx(v02, 28400 / 28262.23 - 1), 'got=' + v02);
    check('U-02b', 'U-02 状态 = ok，文案 = 期货 +0.49%', C.futNavState('NQ', '2026-12-23', pts02, NOW) === 'ok' && C.stateLabel('ok', v02).text === '期货 +0.49%', C.stateLabel('ok', v02).text);
  } catch (e) { check('U-02', 'U-02 执行', false, e.stack); }

  try {
    // U-03 两个交易时段（时段内加密，16:59→次日 07:00 缺口 14h 分两段）：ref = D 段末点 28000
    const pts03 = seg('2026-12-24 07:00:00', '2026-12-24 16:59:00', 27900, 28000).concat(seg('2026-12-25 07:00:00', '2026-12-25 10:00:00', 28200, 28400));
    const v03 = C.futNavVal('NQ', '2026-12-24', pts03, NOW);
    check('U-03a', '16:59→次日 07:00 缺口分成两段，ref=28000 → +1.43%', approx(v03, 28400 / 28000 - 1), 'got=' + v03);
    check('U-03b', 'U-03 文案 = 期货 +1.43%', C.stateLabel('ok', v03).text === '期货 +1.43%', C.stateLabel('ok', v03).text);
  } catch (e) { check('U-03', 'U-03 执行', false, e.stack); }

  try {
    // U-04 五种 null 与状态映射
    const pts04 = seg('2026-12-24 07:00:00', '2026-12-24 08:00:00', 100, 101);
    const cases = [
      ['无 D', 'NQ', '', pts04, NOW, 'no_nav', '无净值日'],
      ['pts 为空', 'NQ', '2026-12-24', [], NOW, 'no_futures', '期货无数据'],
      ['sym=NK', 'NK', '2026-12-24', pts04, NOW, 'unsupported', '不支持·未修正'],
      ['D 落后 9 天', 'NQ', '2026-12-18', pts04, NOW, 'stale_nav', '净值日偏旧'],
      ['last 段 12-24 而 D=12-26', 'NQ', '2026-12-26', pts04, NOW, 'bad_series', '数据异常'],
    ];
    for (const [nm, sym, D, pts, now, st, txt] of cases) {
      const v = C.futNavVal(sym, D, pts, now);
      const s = C.futNavState(sym, D, pts, now);
      const lab = C.stateLabel(s, null);
      check('U-04', nm + ' → null，状态 ' + st + ' / ' + txt, v === null && s === st && lab.text === txt, `v=${v} state=${s} text=${lab && lab.text}`);
    }
  } catch (e) { check('U-04', 'U-04 执行', false, e.stack); }

  try {
    // U-05 调用方按 0 处理 null；不出现 NaN；状态文案
    const labels = [
      ['unsupported', null, '不支持·未修正'], ['no_nav', null, '无净值日'], ['no_futures', null, '期货无数据'],
      ['stale_nav', null, '净值日偏旧'], ['bad_series', null, '数据异常'], ['flat', 0, '休市·未修正'], ['ok', 0.0042, '期货 +0.42%'],
    ];
    for (const [st, adj, txt] of labels) {
      const lab = C.stateLabel(st, adj);
      check('U-05', `stateLabel(${st}) = ${txt}`, lab.text === txt, JSON.stringify(lab));
    }
    const l1 = C.livePrem(2.0, 1.8, 0, 0, null);
    const l2 = C.livePrem(2.0, 1.8, 0, 0, 0);
    const l3 = C.livePrem(2.0, 1.8, 0, 0, 0.0042);
    check('U-05', 'adj=null / 0 / 0.0042 时 1+adj 分别按 0 / 0 / +0.42% 计，不出现 NaN',
      isFinite(l1) && isFinite(l2) && isFinite(l3) && approx(l1, l2) && approx(l3, 2.0 / (1.8 * 1.0042) - 1),
      [l1, l2, l3].join(','));
    check('U-05', 'stateLabel(ok, -0.0042) = 期货 -0.42%', C.stateLabel('ok', -0.0042).text === '期货 -0.42%', C.stateLabel('ok', -0.0042).text);
    check('U-05', '空白/未知 state 不产生异常文案', C.stateLabel('', null).text === '', JSON.stringify(C.stateLabel('', null)));
  } catch (e) { check('U-05', 'U-05 执行', false, e.stack); }

  try {
    // U-06 买一/卖一复算
    const a = C.livePrem(2.0, 1.8, 1.99, 2.01, 0);
    const b = C.livePrem(1.7, 1.8, 1.69, 1.71, 0);
    const c = C.livePrem(2.0, 1.8, 0, 2.01, 0);
    check('U-06a', 'v0=+11.11% 用买一 → 1.99/1.8−1 = +10.56%', approx(a, 1.99 / 1.8 - 1) && C.fmtPct(a) === '10.56%', C.fmtPct(a));
    check('U-06b', 'v0=−5.56% 用卖一 → 1.71/1.8−1 = −5.00%', approx(b, 1.71 / 1.8 - 1) && C.fmtPct(b) === '-5.00%', C.fmtPct(b));
    check('U-06c', '买一=0 回退现价 → +11.11%', approx(c, 2.0 / 1.8 - 1) && C.fmtPct(c) === '11.11%', C.fmtPct(c));
    check('U-06d', 'bookAdjV 直接调用与 livePrem 一致', approx(C.bookAdjV(2.0, 1.8, 1.99, 2.01), a), C.bookAdjV(2.0, 1.8, 1.99, 2.01));
  } catch (e) { check('U-06', 'U-06 执行', false, e.stack); }

  try {
    // U-07 IOPV 缺失/0/负数 → null → —
    const cases = [['IOPV=0', C.iopvPrem(2.0, 0)], ['IOPV 缺失', C.iopvPrem(2.0, null)], ['IOPV undefined', C.iopvPrem(2.0, undefined)], ['IOPV<0', C.iopvPrem(2.0, -1)], ['price=0', C.iopvPrem(0, 1.8)]];
    for (const [nm, v] of cases) check('U-07', nm + ' → IOPV 溢价率 = null，显示 —', v === null && C.fmtPct(v) === '—', String(v));
    check('U-07', '正常 IOPV：2.0/1.8−1 → 11.11%', C.fmtPct(C.iopvPrem(2.0, 1.8)) === '11.11%', C.fmtPct(C.iopvPrem(2.0, 1.8)));
  } catch (e) { check('U-07', 'U-07 执行', false, e.stack); }

  // ---- 区间收益 / 高点回撤（periodMetrics、ymdAdd、navRows） ----
  try {
    const D = (d, v) => ({ FSRQ: d, LJJZ: String(v), DWJZ: String(v) });
    const raw = [
      D('2026-12-25', 21.0), D('2021-12-20', 10.0), D('2026-12-24', 21.5), D('2026-12-15', 20.0), D('2026-12-18', 17.0),
      D('2026-09-20', 19.0), D('2026-06-25', 18.0), D('2026-06-20', 17.0), D('2026-03-20', 16.0), D('2025-12-31', 15.0),
      D('2025-12-20', 14.0), D('2024-12-20', 13.0), D('2023-12-20', 12.0), D('2022-12-20', 11.0),
      { FSRQ: '2026-12-26', LJJZ: '0' }, { FSRQ: 'bad', LJJZ: '1' }, null, { FSRQ: '2026-12-27', LJJZ: 'abc' },
    ];
    const m = C.periodMetrics(raw);
    check('PM-01', 'periodMetrics：近1周 = 最新 ÷ 7 天前最近净值 − 1（21.0 / 17.0）', approx(m.w1, 21.0 / 17.0 - 1), String(m.w1));
    check('PM-02', '近1月 / 近3月：日历平移遇非交易日取之前最近净值日（21.0 / 19.0）', approx(m.m1, 21.0 / 19.0 - 1) && approx(m.m3, 21.0 / 19.0 - 1), m.m1 + ' / ' + m.m3);
    check('PM-03', '近6月 / 今年以来（去年最后一个净值）/ 近1年', approx(m.m6, 21.0 / 18.0 - 1) && approx(m.ytd, 21.0 / 15.0 - 1) && approx(m.y1, 21.0 / 14.0 - 1), [m.m6, m.ytd, m.y1].join(' / '));
    check('PM-04', '近2年 / 近3年 / 近5年 / 近10年（成立不足返回 null，不报错）', approx(m.y2, 21.0 / 13.0 - 1) && approx(m.y3, 21.0 / 12.0 - 1) && approx(m.y5, 21.0 / 10.0 - 1) && m.y10 === null, [m.y2, m.y3, m.y5, m.y10].join(' / '));
    check('PM-05', '高点回撤 = 最新 ÷ 历史最高 − 1（21.0 / 21.5 − 1）；处于历史最高时为 0', approx(m.dd, 21.0 / 21.5 - 1) && C.periodMetrics([D('2026-12-24', 5.0), D('2026-12-25', 5.0)]).dd === 0, String(m.dd));
    check('PM-06', '输出键齐全（10 个区间 + dd）；空数据 / 单条数据不报错', Object.keys(m).sort().join(',') === 'dd,m1,m3,m6,w1,y1,y10,y2,y3,y5,ytd' && C.periodMetrics([]).dd === null && C.periodMetrics([D('2026-12-25', 1.0)]).w1 === null, Object.keys(m).join(','));
    check('PM-07', 'ymdAdd：月末 / 闰年 / 日偏移 / 非法输入', C.ymdAdd('2026-03-31', 'm', -1) === '2026-02-28' && C.ymdAdd('2024-02-29', 'y', -1) === '2023-02-28' && C.ymdAdd('2026-03-01', 'd', -7) === '2026-02-22' && C.ymdAdd('bad', 'm', -1) === '', [C.ymdAdd('2026-03-31', 'm', -1), C.ymdAdd('2024-02-29', 'y', -1), C.ymdAdd('2026-03-01', 'd', -7)].join(' / '));
  } catch (e) { check('PM-01', '区间收益算法执行', false, e.stack); }

  // ---- 补充边界：分段阈值 / 映射 / 美国50 ----
  try {
    const p45 = [P('2026-12-23 23:30:00', 100), P('2026-12-24 00:15:00', 150)]; // 恰好 45 分钟 → 同段
    check('X-01', '相邻点间隔 = 45 分钟不切段（segD=last → 0）', C.futNavVal('NQ', '2026-12-23', p45, NOW) === 0, C.futNavVal('NQ', '2026-12-23', p45, NOW));
    const p46 = [P('2026-12-23 23:00:00', 100), P('2026-12-24 00:01:00', 150)]; // 61 分钟 → 切段
    check('X-02', '相邻点间隔 > 45 分钟切段（跨日 → +50%）', approx(C.futNavVal('NQ', '2026-12-23', p46, NOW), 0.5), C.futNavVal('NQ', '2026-12-23', p46, NOW));
    const p47 = [P('2026-12-23 23:00:00', 100), P('2026-12-23 23:45:00', 110), P('2026-12-24 00:31:00', 150)];
    check('X-03', 'D 段含多点且末点为 ref（100→110→次日150；ref=110 → +36.36%）', approx(C.futNavVal('NQ', '2026-12-23', p47, NOW), 150 / 110 - 1), C.futNavVal('NQ', '2026-12-23', p47, NOW));
    const stalePts = seg('2026-12-20 07:00:00', '2026-12-20 08:00:00', 100, 101);
    check('X-04', '净值日落后恰好 7 天不算 stale（按 D 段=last → 0）', C.futNavVal('NQ', '2026-12-20', stalePts, NOW) === 0 && C.futNavState('NQ', '2026-12-20', stalePts, NOW) === 'flat', C.futNavState('NQ', '2026-12-20', stalePts, NOW));
    const stalePts2 = seg('2026-12-19 07:00:00', '2026-12-19 08:00:00', 100, 101);
    check('X-05', '净值日落后 8 天 → stale_nav / null', C.futNavVal('NQ', '2026-12-19', stalePts2, NOW) === null && C.futNavState('NQ', '2026-12-19', stalePts2, NOW) === 'stale_nav', C.futNavState('NQ', '2026-12-19', stalePts2, NOW));
    // 美国50 = 0.7*ES + 0.3*NQ
    const es = seg('2026-12-23 08:00:00', '2026-12-23 17:00:00', 100, 100).concat(seg('2026-12-24 08:00:00', '2026-12-24 10:00:00', 100, 101));
    const nq = seg('2026-12-23 08:00:00', '2026-12-23 17:00:00', 200, 200).concat(seg('2026-12-24 08:00:00', '2026-12-24 10:00:00', 200, 204));
    const us50 = C.futNavCat('usa50', '2026-12-23', { ES: es, NQ: nq }, NOW);
    check('X-06', 'usa50 = 0.7·ES + 0.3·NQ（ES +1% / NQ +2% → +1.30%）', us50.state === 'ok' && approx(us50.adj, 0.7 * 0.01 + 0.3 * 0.02), JSON.stringify(us50));
    const us50b = C.futNavCat('usa50', '2026-12-23', { ES: es }, NOW);
    check('X-07', 'usa50 任一期货缺失 → adj=null，状态取缺失方', us50b.adj === null && us50b.state === 'no_futures', JSON.stringify(us50b));
    check('X-08', 'dji→YM，未知分类 → unsupported',
      C.futNavCat('dji', '2026-12-23', { YM: es }, NOW).state === 'ok' && C.futNavCat('gold', '2026-12-23', { NQ: nq }, NOW).state === 'unsupported');
    check('X-09', 'futChg = 末点/首点 − 1（仅展示）', approx(C.futChg(ptsGroup()), 28262.23 / 28142.5 - 1), C.futChg(ptsGroup()));
  } catch (e) { check('X-01', '补充边界执行', false, e.stack); }

  function ptsGroup() { return [P('2026-12-24 07:00:00', 28142.50), P('2026-12-24 10:00:00', 28200), P('2026-12-25 02:14:00', 28262.23)]; }

  // ---- 格式化 ----
  try {
    check('F-01', 'fmtPct 2 位小数 / 缺失 —', C.fmtPct(0.2033) === '20.33%' && C.fmtPct(-0.05) === '-5.00%' && C.fmtPct(null) === '—' && C.fmtPct(0.0042, true) === '+0.42%' && C.fmtPct(-0.0042, true) === '-0.42%',
      [C.fmtPct(0.2033), C.fmtPct(-0.05), C.fmtPct(null), C.fmtPct(0.0042, true)].join('|'));
    const fsd = [[0, '0'], [3.2, '+3.20万'], [-1.2, '-1.20万'], [150.4, '+150万'], [-123.6, '-124万'], [null, '—'], [99.995, '+100.00万']];
    for (const [v, exp] of fsd) check('F-02', `fmtShareDelta(${v}) = ${exp}`, C.fmtShareDelta(v) === exp, C.fmtShareDelta(v));
  } catch (e) { check('F-01', '格式化执行', false, e.stack); }

  // ---- 新增份额 B/C ----
  try {
    const data = { generatedAt: '2026-12-27T09:00:00+08:00', latestDate: '2026-12-25', prevDate: '2026-12-24', unit: '万份', latest: { '513100': 968461.06, '159941': 2301031.02 }, prev: { '513100': 968461.06, '159941': 2300000.0 } };
    const today = '2026-12-27', nowStr = '2026-12-27 10:00';
    // B 一致
    let r = C.shareCalc('B', data, {}, '159941', 2301031.02, today, nowStr);
    check('S-01', 'B 一致：|cur−latest|≤1 → v=latest−prev，副标 12-24→12-25（数据期）', approx(r.v, 1031.02) && r.sub === '12-24→12-25' && r.kind === 'B' && r.obsChanged === false, JSON.stringify(r));
    r = C.shareCalc('B', data, { '159941': { shares: 1, seenAt: '2026-12-25 10:00', firstSeen: '2026-12-25 10:00' } }, '159941', 2301031.5, today, nowStr);
    check('S-02', 'B 一致边界：差 0.48 万份 ≤1 → 仍走 B', r.kind === 'B' && approx(r.v, 1031.02), JSON.stringify(r));
    // B 过期
    r = C.shareCalc('B', data, {}, '159941', 2302000, today, nowStr);
    check('S-03', 'B 过期：|cur−latest|>1 → v=cur−latest，副标 较 12-25（跨 N 天），expired', approx(r.v, 2302000 - 2301031.02) && r.sub === '较 12-25（跨 2 天）' && r.expired === true && r.kind === 'B-stale', JSON.stringify(r));
    // B 未命中该基金 → C
    r = C.shareCalc('B', data, {}, '161130', 12345.67, today, nowStr);
    check('S-04', 'B 源未命中该基金 → 回落 C（首次记录）', r.v === null && r.sub === '首次记录' && r.kind === 'C' && r.obsChanged === true && r.obs['161130'].shares === 12345.67, JSON.stringify(r));
    // C 首次
    let obs0 = { '161130': { shares: 12000, seenAt: '2026-12-26 14:05', firstSeen: '2026-12-25 09:00' } };
    const obs0Copy = JSON.stringify(obs0);
    r = C.shareCalc('C', null, obs0, '161130', 12345.67, today, nowStr);
    check('S-05', 'C 跨日：v = 当前 − 上次记录.shares（12345.67−12000），副标 较观察日 12-26（跨 1 天）；shares/seenAt 记为最新观察，基准存 baseShares/baseSeenAt', approx(r.v, 345.67) && r.sub === '较观察日 12-26（跨 1 天）' && r.kind === 'C' && r.obsChanged === true && r.obs['161130'].shares === 12345.67 && r.obs['161130'].seenAt === nowStr && r.obs['161130'].baseShares === 12000 && r.obs['161130'].baseSeenAt === '2026-12-26 14:05' && r.obs['161130'].firstSeen === '2026-12-25 09:00', JSON.stringify(r));
    check('S-06', 'shareCalc 不修改传入 obs（纯函数）', JSON.stringify(obs0) === obs0Copy);
    // C 同日多次：基准保持为上一观察日最后值，delta 稳定
    const obs1 = r.obs;
    const r2 = C.shareCalc('C', null, obs1, '161130', 12350.0, today, '2026-12-27 10:05');
    check('S-07', 'C 同日盘中：基准仍是 12-26 的 12000（baseShares），最新 shares/seenAt 更新为 12350 / 10:05，delta=350，副标不变', approx(r2.v, 350) && r2.sub === '较观察日 12-26（跨 1 天）' && r2.obs['161130'].baseShares === 12000 && r2.obs['161130'].shares === 12350 && r2.obs['161130'].seenAt === '2026-12-27 10:05', JSON.stringify(r2.obs['161130']));
    const r3 = C.shareCalc('C', null, r2.obs, '161130', 12350.0, today, '2026-12-27 10:10');
    check('S-08', 'C 同日值未变：delta 仍 350，不重复写 obs', approx(r3.v, 350) && r3.obsChanged === false, JSON.stringify(r3.v));
    // 次日：基准换成今日最后观察（12350）
    const r4 = C.shareCalc('C', null, r3.obs, '161130', 12400.0, '2026-12-28', '2026-12-28 09:35');
    check('S-09', 'C 次日：v = 12400−12350 = 50，副标 较观察日 12-27（跨 1 天）', approx(r4.v, 50) && r4.sub === '较观察日 12-27（跨 1 天）', JSON.stringify(r4.v) + ' ' + r4.sub);
    // 跨多日
    const r5 = C.shareCalc('C', null, { '161130': { shares: 10000, seenAt: '2026-12-24 15:00', firstSeen: '2026-12-20 10:00' } }, '161130', 10010.5, today, nowStr);
    check('S-10', 'C 跨 3 天：v=10.5，副标 较观察日 12-24（跨 3 天）', approx(r5.v, 10.5) && r5.sub === '较观察日 12-24（跨 3 天）', JSON.stringify(r5.v) + ' ' + r5.sub);
    // 仅 spec 字段的旧记录兼容
    const r6 = C.shareCalc('C', null, { '161130': { shares: 900, seenAt: '2026-12-26 10:00', firstSeen: '2026-12-26 10:00' } }, '161130', 900, today, nowStr);
    check('S-11', 'C 份额未变：v=0，副标 较观察日 12-26（跨 1 天）', r6.v === 0 && r6.sub === '较观察日 12-26（跨 1 天）' && C.fmtShareDelta(r6.v) === '0', JSON.stringify(r6.v) + ' ' + r6.sub);
  } catch (e) { check('S-01', '新增份额算法执行', false, e.stack); }
}

/* =====================================================================
 * 二、静态检查 U-09 / U-13 / U-14 / 结构
 * ===================================================================== */
try {
  const low = html.toLowerCase();
  const forbid = ['doubao', 'volc', 'miaoda', 'miaodaruntime', '二维码', 'qrcode', '加群', '加微信', '开户', '返佣', '粉丝群', 'qq群', '微信 group', 'google-analytics', 'googletagmanager', 'cnzz', 'umami', 'baidu hm', '<img', 'fonts.googleapis', 'fonts.gstatic'];
  const hits = forbid.filter(k => low.includes(k));
  check('U-09', '无平台/商业/统计/外链图片字体引用（源码扫描）', hits.length === 0, hits.join(', '));
  check('U-09', '无外链 <link> / 无隐藏角标脚本', !/<link\b/i.test(html) && !/badge|角标/i.test(html), (/<link\b/i.test(html) ? 'has <link>' : '') + (/角标/i.test(html) ? ' mentions 角标' : ''));

  const texts = ['买一', '卖一', '汇率已由 IOPV 反映', '按净值日', 'historyofmarket.com', 'CC BY 4.0', '不构成投资建议',
    '休市·未修正', '不支持·未修正', '无净值日', '期货无数据', '净值日偏旧', '数据异常', '估算值仅供参考', '最新一期份额 − 上一期（数据晚一天）',
    '高点回撤', '远期 PE', '30 极度恐慌', '联接', '每月最后一点', '每个自然月最后一个点', 'PE(TTM)'];
  const miss = texts.filter(t => !html.includes(t));
  check('U-13', '说明文本齐全（买一/卖一/汇率已由 IOPV 反映/按净值日/署名/免责/FR-05 各状态/高点回撤/远期 PE/30 极度恐慌/联接/月等权）', miss.length === 0, '缺少: ' + miss.join(' | '));
  const docIds = [...html.matchAll(/<div class="docPane" data-doc="([^"]+)"/g)].map(m => m[1]);
  check('U-13', '「说明与口径」按 5 个 tab 分 pane（main/rank/arb/quota/val），初始仅 main 可见',
    docIds.join(',') === 'main,rank,arb,quota,val' && /<div class="docPane" data-doc="main">/.test(html) && /<div class="docPane" data-doc="rank" hidden>/.test(html) && /<div class="docPane" data-doc="val" hidden>/.test(html), docIds.join(','));

  const title = (html.match(/<title>([\s\S]*?)<\/title>/) || [])[1];
  check('U-14', '页面 <title> = 纳指/标普 QDII 看板', title === '纳指/标普 QDII 看板', title);
  const thead = (html.match(/<table class="tbl" id="mainTbl">[\s\S]*?<thead>([\s\S]*?)<\/thead>/) || [])[1] || '';
  const ths = [...thead.matchAll(/<th[^>]*data-k="([^"]+)"[^>]*>([^<]+)<\/th>/g)].map(m => [m[1], m[2].trim()]);
  const thMap = Object.fromEntries(ths);
  const needCols = [['name', '名称/代码'], ['price', '现价'], ['chg', '涨跌幅'], ['premI', 'IOPV溢价率'], ['prem', '实时溢价率'], ['amt', '成交额'], ['fee', '管托费'], ['shareChg', '新增份额'], ['shareWan', '份额(亿份)'], ['r1w', '近1周'], ['r1m', '近1月'], ['r3m', '近3月'], ['r6m', '近6月'], ['rytd', '今年以来'], ['r1y', '近1年'], ['r2y', '近2年'], ['r3y', '近3年'], ['r5y', '近5年'], ['r10y', '近10年'], ['dd', '高点回撤']];
  const badCols = needCols.filter(([k, lab]) => thMap[k] !== lab);
  check('U-14', '主表 20 列齐全且顺序正确（买一/卖一/IOPV/跟踪指数 4 列已删除；收益拆为 10 个区间 + 高点回撤）',
    ths.length === 20 && badCols.length === 0 && !['bid', 'ask', 'iopv', 'idx'].some(k => k in thMap), `count=${ths.length} bad=${JSON.stringify(badCols)}`);
  const headRe = /<thead>[\s\S]*?<\/thead>/.exec(html.slice(html.indexOf('id="mainTbl"')))[0];
  check('U-14', '主表列头带 data-k（可点排序）且“实时溢价率”说明含状态小字', (headRe.match(/<th /g) || []).length === 20, (headRe.match(/<th /g) || []).length);
  const qHead = (/<table class="tbl" id="quotaTbl">[\s\S]*?<thead>([\s\S]*?)<\/thead>/.exec(html) || [])[1] || '';
  const qKeys = [...qHead.matchAll(/<th[^>]*data-k="([^"]+)"[^>]*>([^<]+)<\/th>/g)].map(m => m[1] + ':' + m[2].trim());
  check('U-14', '额度表 7 列表头均可排序（name/lim/dir/fee/r1y/size/te）', qKeys.join(',') === 'name:基金,lim:额度(代销),dir:额度(直销),fee:费率,r1y:近1年,size:规模(亿),te:跟踪误差', qKeys.join(','));
  const navLabels = [...html.matchAll(/<button data-tab="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)].map(m => [m[1], m[2].replace(/<[^>]+>/g, '').trim()]);
  check('U-10-S', '底部 5 个 tab：主表/排行/套利/额度/估值（含 SVG 图标）', navLabels.length === 5 && navLabels.map(x => x[1]).join(',') === '主表,排行,套利,额度,估值' && (html.match(/<button data-tab="[^"]+"[^>]*>\s*<svg/g) || []).length === 5, JSON.stringify(navLabels));
  check('U-10-S', '360px 布局关键样式：表格容器 overflow-x:auto、首列 sticky、头部 sticky、底部 tab 固定且 min-height≥44px',
    /\.tblwrap\{[^}]*overflow-x:auto/.test(html) && /\.tbl td:first-child[^{]*\{[^}]*position:sticky/.test(html) && /\.hdr\{[^}]*position:sticky/.test(html) && /\.bnav\{[^}]*position:fixed/.test(html) && /\.bnav button\{[^}]*min-height:(4[4-9]|[5-9]\d)px/.test(html));
  check('U-10-S', '表头冻结：thead th sticky 吸顶、tblwrap 纵向滚动、fitTblwrap 动态 max-height',
    /\.tbl thead th\{[^}]*position:sticky;top:0/.test(html) && /\.tblwrap\{[^}]*overflow:auto/.test(html) && /function fitTblwrap\(\)/.test(html));
  check('U-10-S', '排行/套利基金名完整显示（允许换行）；估值三卡始终竖排（无三列 grid）',
    /#rankTbl \.nm,#arbTbl \.nm\{[^}]*white-space:normal/.test(html) && /\.cards\{display:flex;flex-direction:column/.test(html) && !/grid-template-columns:repeat\(3/.test(html));
  check('U-10-S', 'viewport meta 存在且含 width=device-width', /<meta name="viewport" content="width=device-width/.test(html));
  const lsKeys = [...new Set([...html.matchAll(/"(nzclean_[a-z0-9_]+)"/g)].map(m => m[1]))];
  const nonPrefix = [...new Set([...html.matchAll(/(?:localStorage\.(?:get|set)Item\()\s*["']([^"']+)["']/g)].map(m => m[1]))].filter(k => !k.startsWith('nzclean_'));
  check('U-10-S', 'localStorage 键统一 nzclean_ 前缀（' + lsKeys.length + ' 个）', lsKeys.length >= 8 && nonPrefix.length === 0, nonPrefix.join(','));
  const peM = html.match(/var PE_TTM_SRC = (\[\[[\s\S]*?\]\]);/);
  let peLen = 0;
  if (peM) { const arr = JSON.parse(peM[1]); peLen = arr.length; check('D-01', 'PE_TTM_SRC 514 条周频序列且末条为 2026-12', arr.length === 514 && arr[0][0] === '2016-12-12' && arr[arr.length - 1][0].startsWith('2026-12'), arr.length + ' ' + arr[0][0] + '..' + arr[arr.length - 1][0]); }
  else check('D-01', 'PE_TTM_SRC 注入完整', false, 'not found');
  check('U-09', 'shares.js 为外部本地文件（页面不硬编码份额种子）', !/"159941":\s*2301/.test(html) && fs.existsSync(path.join(SITE, 'shares.js')));
} catch (e) { check('STATIC', '静态检查执行', false, e.stack); }

/* =====================================================================
 * 三、工具层 U-12：Python 测试
 * ===================================================================== */
try {
  const py = spawnSync('python', [path.join('tests', 'test_fetch_shares.py')], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000, env: { ...process.env, PYTHONIOENCODING: 'utf-8', NZ_SKIP_LIVE: '' },
  });
  const out = ((py.stdout || '') + '\n' + (py.stderr || '')).trim();
  const ran = /Ran (\d+) tests/.test(out) ? out.match(/Ran (\d+) tests/)[1] : '?';
  check('U-12', `fetch_shares.py 测试全部通过（${ran} 项，含真实接口与 513100 对账）`, py.status === 0 && /OK/.test(out), out.slice(-1200));
  console.log('      ' + out.split(/\r?\n/).filter(l => /^test_|^Ran |^OK|^FAILED/.test(l)).join('\n      '));
} catch (e) { check('U-12', 'fetch_shares.py 测试执行', false, e.stack); }

/* =====================================================================
 * 四、浏览器实测（Edge 无头 + CDP）
 * ===================================================================== */
class Browser {
  constructor() {
    this.id = 0; this.waiters = new Map();
    this.requests = []; this.responses = []; this.exceptions = []; this.consoleErrors = [];
    this.ud = null; this.child = null;
  }
  reset() { this.requests = []; this.responses = []; this.exceptions = []; this.consoleErrors = []; }
  async launch() {
    if (!fs.existsSync(EDGE)) throw new Error('未找到 Edge: ' + EDGE);
    this.id = 0; this.waiters = new Map();
    this.ud = fs.mkdtempSync(path.join(os.tmpdir(), 'nz-test-edge-'));
    this.child = spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + this.ud, '--no-first-run', '--no-default-browser-check',
      '--disable-gpu', '--disable-extensions', '--window-size=360,800', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let errTail = '';
    this.child.stderr.on('data', d => { errTail = (errTail + d.toString()).slice(-600); });
    const pf = path.join(this.ud, 'DevToolsActivePort');
    const t0 = Date.now();
    // 注意：Windows 上 Edge 的启动进程可能把自身交接给新进程后立刻以 0 退出，
    // 所以这里不能用 child.exitCode 判失败，只能以 DevToolsActivePort 是否出现为准。
    while (!fs.existsSync(pf)) {
      if (Date.now() - t0 > 30000) { await this.close(); throw new Error('Edge 启动超时' + (errTail ? ' ' + errTail.replace(/\s+/g, ' ').slice(-300) : '')); }
      await sleep(100);
    }
    const port = fs.readFileSync(pf, 'utf8').trim().split(/\r?\n/)[0];
    let list = [];
    for (let i = 0; i < 30; i++) {
      try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch (e) { list = []; }
      if (list.some(t => t.type === 'page')) break;
      await sleep(100);
    }
    const page = list.find(t => t.type === 'page');
    if (!page) throw new Error('未找到页面 target');
    this.ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.waiters.has(m.id)) { this.waiters.get(m.id)(m); this.waiters.delete(m.id); return; }
      if (m.method === 'Network.requestWillBeSent') this.requests.push(m.params.request.url);
      else if (m.method === 'Network.responseReceived') this.responses.push([m.params.response.status, m.params.response.url]);
      else if (m.method === 'Runtime.exceptionThrown') this.exceptions.push(((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text || '').slice(0, 400));
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') this.consoleErrors.push(m.params.args.map(a => a.value || a.description).join(' ').slice(0, 400));
    };
    await this.send('Page.enable'); await this.send('Runtime.enable'); await this.send('Network.enable'); await this.send('Log.enable');
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const i = ++this.id;
      this.waiters.set(i, m => m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result));
      this.ws.send(JSON.stringify({ id: i, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval: ' + ((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text));
    return r.result ? r.result.value : undefined;
  }
  async waitFor(expr, timeout = 15000, interval = 400) {
    const t0 = Date.now(); let last;
    while (Date.now() - t0 < timeout) {
      try { last = await this.eval(expr); } catch (e) { last = undefined; }
      if (last) return last;
      await sleep(interval);
    }
    return last;
  }
  async setMobile(ua) {
    await this.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
    await this.send('Emulation.setUserAgentOverride', { userAgent: ua, platform: ua.includes('Android') ? 'Linux armv8l' : 'Win32' });
  }
  async setOffline(on) {
    await this.send('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }
  async goto(url) {
    this.reset();
    await this.send('Page.navigate', { url });
    await sleep(500);
  }
  async close() {
    // 先让 Edge 自己退出（Browser.close 会连带关闭 GPU/renderer 子进程）；
    // 但 Windows 上启动进程可能与真实浏览器进程不是同一个 pid，单靠 child.kill() 会留下孤儿进程，
    // 所以再按本次唯一的 user-data-dir 名做一次兜底清理（仅匹配带 nz-test-edge-XXXXXX 的 Edge 进程）。
    try {
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ id: 999999999, method: 'Browser.close', params: {} }));
    } catch (e) {}
    for (let i = 0; i < 12; i++) await sleep(100);
    try { this.ws && this.ws.close(); } catch (e) {}
    this.ws = null;
    if (this.child && this.child.exitCode === null) { try { this.child.kill(); } catch (e) {} }
    this.child = null;
    if (this.ud) {
      const tag = path.basename(this.ud);
      try {
        // 沙箱屏蔽了 wmic，改用 PowerShell 按本次唯一 user-data-dir 名兜底结束残留 Edge 进程
        spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
          `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${tag}*' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }`],
          { stdio: 'ignore', timeout: 15000, windowsHide: true });
      } catch (e) {}
      for (let i = 0; i < 6; i++) {
        try { fs.rmSync(this.ud, { recursive: true, force: true }); break; } catch (e) { await sleep(200); }
      }
      this.ud = null;
    }
  }
}

async function browserTests() {
  const B = new Browser();
  let server = null;
  const PROXY_PORT = 8877;
  let tmpDir = null;
  try {
    let launched = false, launchErr = null;
    for (let attempt = 0; attempt < 2 && !launched; attempt++) {
      try { await B.launch(); launched = true; } catch (e) { launchErr = e; try { await B.close(); } catch (_) {} await sleep(800); }
    }
    if (!launched) { check('U-10', '浏览器启动（Edge 无头）', false, launchErr && launchErr.message); return; }

    const evalJson = async expr => JSON.parse(await B.eval(`JSON.stringify((()=>{${expr}})())`));
    const docNow = async () => B.eval(`[...document.querySelectorAll('#doc .docPane')].filter(d=>!d.hidden).map(d=>d.getAttribute('data-doc')).join()`);
    const docSeq = ['main'];

    /* ---------- U-10 手机 360px 全流程 ---------- */
    try {
      await B.setMobile(MOBILE_UA);
      await B.goto('about:blank');
      await B.goto(FILE_URL);
      // 等首屏数据请求全部落定，再清 localStorage 并重载，避免上一轮在途请求回写缓存造成竞态
      await B.waitFor(`(()=>{const tr=document.querySelector('#mainBody tr'); return !!tr && tr.children[14].textContent.trim()!=='—' && /休市·未修正|期货 [+-]\\d/.test(tr.children[4].textContent);})()`, 30000);
      await B.eval(`localStorage.clear()`);
      await B.goto(FILE_URL);
      const ready = await B.waitFor(`(()=>{const tr=document.querySelector('#mainBody tr'); if(!tr||tr.children.length<20) return false;
        const td=tr.children[1].textContent.trim(); const st=tr.children[4].textContent; const m=tr.children[14].textContent.trim();
        return document.querySelectorAll('#mainBody tr').length===20 && td!=='—' && /休市·未修正|期货 [+-]\\d/.test(st) && m!=='—';})()`, 30000);
      check('U-10', '手机 UA + file:// 加载：20 行、行情/净值/期货/阶段涨幅到位', !!ready, await B.eval(`document.querySelector('#mainBody tr') ? document.querySelector('#mainBody tr').textContent.slice(0,160) : 'no rows'`));
      await B.waitFor(`['#idxNdx','#idxInx','#idxDji'].every(s => document.querySelector(s).textContent.trim() !== '—')`, 15000);
      const snap = await evalJson(`
        const trs=[...document.querySelectorAll('#mainBody tr')];
        const row513=trs.find(t=>t.getAttribute('data-code')==='513100')||trs[0];
        const r0=row513; const t0=getComputedStyle(r0.children[0]); const hdr=getComputedStyle(document.querySelector('.hdr'));
        const wrap=getComputedStyle(document.querySelector('.pane:not([hidden]) .tblwrap'));
        const navs=[...document.querySelectorAll('#bnav button')].map(b=>{const x=b.getBoundingClientRect();return {t:b.textContent.trim(),w:Math.round(x.width),h:Math.round(x.height)};});
        return {title:document.title, iw:innerWidth, sw:document.documentElement.scrollWidth, bw:document.body.scrollWidth,
          hdrPos:hdr.position, td0Pos:t0.position, wrapOx:wrap.overflowX, wrapOy:wrap.overflowY, wrapMaxH:wrap.maxHeight,
          thPos:getComputedStyle(document.querySelector('#mainTbl thead th')).position,
          docVis:[...document.querySelectorAll('#doc .docPane')].filter(d=>!d.hidden).map(d=>d.getAttribute('data-doc')),
          bnavPos:getComputedStyle(document.querySelector('#bnav')).position,
          navs, nRows:trs.length, nTds:r0.children.length, cellCounts:[...new Set(trs.map(t=>t.children.length))],
          r0:[...r0.children].map(td=>td.innerText.replace(/\\s+/g,' ').trim()), hasDev: trs.some(t=>/NaN|undefined/.test(t.textContent)),
          premVals:trs.map(t=>{const m=/^([+-]?\\d+\\.\\d{2})%/.exec(t.children[4].textContent.trim()); return m?parseFloat(m[1]):null;}),
          sorted:[...document.querySelectorAll('#mainTbl thead th.sorted')].map(t=>t.getAttribute('data-k')),
          heads:[...document.querySelectorAll('#mainTbl thead th')].map(t=>t.textContent.trim()),
          sharesTxt:document.querySelector('#sharesTxt').textContent, conn:document.querySelector('#connTxt').textContent, qt:document.querySelector('#quoteTime').textContent,
          fut:document.querySelector('#futBar').textContent, idx:[document.querySelector('#idxNdx').textContent, document.querySelector('#idxInx').textContent, document.querySelector('#idxDji').textContent], lsWarnHidden:document.querySelector('#lsWarn').hidden, emWarnHidden:document.querySelector('#emWarn').hidden
        };`);
      check('U-10', '标题正确、360px 无页面级横向溢出（仅表格容器 overflow-x:auto）', snap.title === '纳指/标普 QDII 看板' && snap.iw === 360 && snap.sw <= 360 && snap.bw <= 360 && ['auto', 'scroll'].includes(snap.wrapOx), JSON.stringify({ iw: snap.iw, sw: snap.sw, bw: snap.bw, wrapOx: snap.wrapOx }));
      check('U-10', '顶部状态条 sticky、底部 5 tab 固定且每个 ≥44×44px', snap.hdrPos === 'sticky' && snap.bnavPos === 'fixed' && snap.navs.length === 5 && snap.navs.every(n => n.w >= 44 && n.h >= 44), JSON.stringify({ hdrPos: snap.hdrPos, bnavPos: snap.bnavPos, navs: snap.navs }));
      check('U-10', '主表首列 sticky', snap.td0Pos === 'sticky', snap.td0Pos);
      check('U-10', '表头冻结：表格区域纵向可滚且 max-height 受限、thead th sticky；说明只显示当前页（main）',
        snap.thPos === 'sticky' && ['auto', 'scroll'].includes(snap.wrapOy) && snap.wrapMaxH !== 'none' && snap.docVis.join(',') === 'main',
        JSON.stringify({ thPos: snap.thPos, wrapOy: snap.wrapOy, wrapMaxH: snap.wrapMaxH, docVis: snap.docVis }));
      check('U-10', '20 行 × 20 列，无 NaN/undefined', snap.nRows === 20 && snap.cellCounts.length === 1 && snap.cellCounts[0] === 20 && !snap.hasDev, JSON.stringify({ rows: snap.nRows, cols: snap.cellCounts, hasDev: snap.hasDev }));
      {
        const pv = snap.premVals, nn = pv.filter(x => x != null), firstNull = pv.indexOf(null);
        const premDesc = nn.length >= 10 && nn.every((x, i, a) => i === 0 || a[i - 1] >= x) && (firstNull < 0 || pv.slice(firstNull).every(x => x == null));
        check('U-14', '主表默认按实时溢价率降序：th.sorted = prem，各行实时溢价率从高到低（无值沉底）',
          snap.sorted.join() === 'prem' && premDesc, JSON.stringify({ sorted: snap.sorted, prems: pv }));
      }
      const r0 = snap.r0;
      const rOk = s => /^([+-]?\d+\.\d{2}%|—)$/.test(s);
      check('U-10', '513100 行数值形态（20 列）：现价 3 位小数 / 涨跌幅 / IOPV溢价率 / 实时溢价率+状态小字 / 成交额 / 管托费 / 新增份额+副标 / 份额亿 / 10 个区间收益 / 高点回撤',
        r0.length === 20 &&
        /^\d+\.\d{3}$/.test(r0[1]) && /^[+-]\d+\.\d{2}%$/.test(r0[2]) && /^[+-]?\d+\.\d{2}%$/.test(r0[3]) &&
        /^[+-]?\d+\.\d{2}% (休市·未修正|期货 [+-]\d+\.\d{2}%)$/.test(r0[4]) &&
        /(亿|万)$/.test(r0[5]) && /^\d+\.\d{2}%$/.test(r0[6]) &&
        /^(0|[+-][\d.]+万|—).*(→|首次记录|较 )/.test(r0[7]) &&
        /^\d+\.\d{2}亿$/.test(r0[8]) &&
        [9, 10, 11, 12, 13, 14, 15, 16, 17, 18].every(i => rOk(r0[i])) &&
        /^-?\d+\.\d{2}%$/.test(r0[19]),
        JSON.stringify(r0));
      check('U-10', '顶部指数条：纳指100/标普500/道琼斯 显示当日涨跌幅（±x.xx%）；期货条用中文名（纳指期货/标普期货/道指期货），不出现 NQ/ES/YM',
        snap.idx.length === 3 && snap.idx.every(t => /^[+-]?\d+\.\d{2}%$/.test(t)) && /^纳指期货 [+-]?\d\.\d{2}% · 标普期货 [+-]?\d\.\d{2}% · 道指期货 [+-]?\d\.\d{2}%$/.test(snap.fut),
        JSON.stringify({ idx: snap.idx, fut: snap.fut }));
      check('U-10', '本地状态：顶部显示「份额：MM-DD 获取」（上次获取份额的日期，不再出现 shares.js 字样），无“本地存储不可用/东财受限”提示',
        /^份额：\d\d-\d\d 获取$/.test(snap.sharesTxt) && !/shares\.js/.test(snap.sharesTxt) && snap.lsWarnHidden === true && snap.emWarnHidden === true, JSON.stringify([snap.sharesTxt, snap.lsWarnHidden, snap.emWarnHidden]));
      const reqBefore = B.requests.slice();
      const lazyHits0 = reqBefore.filter(u => /fundMNRank|FundMNInverstPosition|FundMNNBasicInformation|historyofmarket/.test(u));
      check('U-10', '未切 tab 前不请求排行/持仓/限额/估值（懒加载）', lazyHits0.length === 0, lazyHits0.slice(0, 3).join(' ; '));
      const flags = { q: reqBefore.some(u => /qt\.gtimg\.cn/.test(u)), idx: reqBefore.some(u => /qt\.gtimg\.cn\/q=usNDX,usINX,usDJI/.test(u)), fut: reqBefore.some(u => /GlobalFuturesMinLine\?symbol=NQ/.test(u)),
        nav: reqBefore.some(u => /FundMNHisNetList/.test(u) && /pageSize=2(?:&|$)/.test(u)), per: reqBefore.some(u => /FundMNHisNetList/.test(u) && /pageSize=6000/.test(u)),
        noOldPeriod: !reqBefore.some(u => /FundMNPeriodIncrease/.test(u)), sh: reqBefore.some(u => /shares\.js$/.test(u)) };
      check('U-10', '初始只请求主表所需：腾讯行情（含美股三大指数）/ 新浪期货 / 净值（pageSize=2）/ 全量累计净值收益（pageSize=6000）/ 本地 shares.js，不再请求 FundMNPeriodIncrease',
        flags.q && flags.idx && flags.fut && flags.nav && flags.per && flags.sh && flags.noOldPeriod, JSON.stringify(flags) + ' ' + reqBefore.slice(0, 10).join(' ; '));

      // U-14 列头排序
      await B.eval(`document.querySelector('#mainTbl thead th[data-k="price"]').click()`);
      await sleep(200);
      const sortDesc = await evalJson(`const v=[...document.querySelectorAll('#mainBody tr')].map(t=>parseFloat(t.children[1].textContent)); return {v, sorted:[...document.querySelectorAll('#mainTbl thead th.sorted')].map(t=>t.getAttribute('data-k'))};`);
      const descOk = sortDesc.v.every((x, i, a) => i === 0 || a[i - 1] >= x);
      await B.eval(`document.querySelector('#mainTbl thead th[data-k="price"]').click()`);
      await sleep(200);
      const sortAsc = await evalJson(`const v=[...document.querySelectorAll('#mainBody tr')].map(t=>parseFloat(t.children[1].textContent)); return {v, sorted:[...document.querySelectorAll('#mainTbl thead th.sorted')].map(t=>t.getAttribute('data-k'))};`);
      const ascOk = sortAsc.v.every((x, i, a) => i === 0 || a[i - 1] <= x);
      check('U-14', '点击「现价」列头可降序/升序排序（高亮 th.sorted）', descOk && ascOk && sortDesc.sorted[0] === 'price' && sortDesc.v.join() !== sortAsc.v.join(), JSON.stringify({ desc: sortDesc.v.slice(0, 5), asc: sortAsc.v.slice(0, 5) }));

      // 排行 tab
      B.reset();
      await B.eval(`document.querySelector('#bnav button[data-tab="rank"]').click()`);
      const rankOk = await B.waitFor(`(()=>{const s=document.querySelector('#rankStatus').textContent; const rows=document.querySelectorAll('#rankBody tr'); return /共 \\d+ 只 · 行情 \\d\\d:\\d\\d/.test(s) && rows.length>=100 && rows[0].children.length===8 && rows[0].children[1].textContent.trim()!=='—';})()`, 45000);
      const rs = await evalJson(`const rows=[...document.querySelectorAll('#rankBody tr')];
        return {status:document.querySelector('#rankStatus').textContent, n:rows.length, r0:[...rows[0].children].map(t=>t.textContent.trim()),
          types:[...new Set(rows.map(r=>r.children[7].textContent.trim()))], est:rows.filter(r=>/估算/.test(r.children[3].textContent)).length,
          priced:rows.filter(r=>r.children[1].textContent.trim()!=='—').length, bad:rows.some(r=>/NaN|undefined/.test(r.textContent))};`);
      check('U-10', '排行：切到本页才加载，显示“共 N 只 · 行情 HH:MM”，默认 120 行 × 8 列，全部有价', !!rankOk && rs.n === 120 && rs.priced === 120 && !rs.bad && rs.r0.length === 8, JSON.stringify(rs).slice(0, 500));
      check('U-10', '排行筛选 chip：ETF / LOF / 封闭式 / 全部 切换正常', await (async () => {
        await B.eval(`document.querySelector('#rankChips .chip[data-rtab="ETF"]').click()`);
        const etf = await evalJson(`return {on:document.querySelector('#rankChips .chip.on').getAttribute('data-rtab'), types:[...new Set([...document.querySelectorAll('#rankBody tr')].map(r=>r.children[7].textContent.trim()))]};`);
        await B.eval(`document.querySelector('#rankChips .chip[data-rtab="all"]').click()`);
        return etf.on === 'ETF' && etf.types.length === 1 && etf.types[0] === 'ETF';
      })());
      check('U-10', '排行切 tab 后发起 fundMNRank 请求（数据来自全市场接口，含分页）', B.requests.filter(u => /fundMNRank/.test(u)).length >= 50, B.requests.filter(u => /fundMNRank/.test(u)).length);
      docSeq.push(await docNow());

      // 套利 tab（持仓估算请求在排行阶段已随 ensureEstimates 发起，一并计入）
      const tabReqAll = B.requests.slice();
      B.reset();
      await B.eval(`document.querySelector('#bnav button[data-tab="arb"]').click()`);
      const arbOk = await B.waitFor(`(()=>{const s=document.querySelector('#arbStatus').textContent; const rows=document.querySelectorAll('#arbBody tr'); if(!/共 \\d+ 只 LOF · 行情 \\d\\d:\\d\\d/.test(s)) return false;
        if(rows.length<20 || rows[0].children.length!==9) return false; if(rows[0].children[1].textContent.trim()==='—') return false;
        if(rows[0].children[6].textContent.trim()==='…') return false; return /估算/.test(document.querySelector('#arbBody').textContent);})()`, 45000);
      const as = await evalJson(`const rows=[...document.querySelectorAll('#arbBody tr')];
        const prems=rows.map(r=>r.children[3].textContent.trim());
        return {status:document.querySelector('#arbStatus').textContent, n:rows.length, r0:[...rows[0].children].map(t=>t.textContent.trim()),
          est:rows.filter(r=>/估算/.test(r.children[3].textContent)).length, limDots:rows.filter(r=>r.children[6].textContent.trim()==='…').length,
          priced:rows.filter(r=>r.children[1].textContent.trim()!=='—').length, bad:rows.some(r=>/NaN|undefined/.test(r.textContent))};`);
      check('U-10', '套利：切 tab 才加载，全部 LOF 按实时溢价率降序，显示行情/估算标签/净值溢价率/限额/费率/新增份额', !!arbOk && as.n >= 40 && as.priced > 0 && as.est > 0 && !as.bad, JSON.stringify(as).slice(0, 600));
      check('U-10', '套利限额列已加载（默认显示前 80 行，剩余未加载数 = 0）', as.limDots === 0, JSON.stringify({ limDots: as.limDots, status: as.status }));
      const arbReq = tabReqAll.concat(B.requests).map(u => u.replace(/[?&]_=\d+/, ''));
      check('U-10', '套利/排行 LOF 估算触发持仓请求（FundMNInverstPosition），套利 tab 触发限额请求（FundMNNBasicInformation）', arbReq.some(u => /FundMNInverstPosition/.test(u)) && arbReq.some(u => /FundMNNBasicInformation/.test(u)),
        'pos=' + arbReq.filter(u => /FundMNInverstPosition/.test(u)).length + ' lim=' + arbReq.filter(u => /FundMNNBasicInformation/.test(u)).length);
      docSeq.push(await docNow());

      // 额度 tab
      await B.eval(`document.querySelector('#bnav button[data-tab="quota"]').click()`);
      await sleep(300);
      docSeq.push(await docNow());
      const q1 = await evalJson(`const rows=[...document.querySelectorAll('#quotaBody tr')];
        return {n:rows.length, t:rows[0].textContent.replace(/\s+/g,' '), h:rows[0].children.length, lk:document.querySelectorAll('#quotaBody .lk').length};`);
      await B.eval(`document.querySelector('#quotaChips .chip[data-qcat="sp"]').click()`);
      await sleep(300);
      const q2 = await evalJson(`const rows=[...document.querySelectorAll('#quotaBody tr')];
        return {n:rows.length, t:rows[0].textContent.replace(/\s+/g,' '), on:document.querySelector('#quotaChips .chip.on').getAttribute('data-qcat'),
          names:rows.map(r=>r.children[0].innerText.replace(/\s+/g,' ').trim()), html:rows.map(r=>r.children[0].innerHTML).join('|'),
          lk:document.querySelectorAll('#quotaBody .lk').length, lkColor:(function(){var e=document.querySelector('#quotaBody .lk'); return e?getComputedStyle(e).color:'';})(),
          te:rows.map(r=>r.children[6].textContent.trim()), lim:rows.map(r=>r.children[1].textContent.trim()), dir:rows.map(r=>r.children[2].textContent.trim())};`);
      check('U-10', '额度 tab：纳指 17 行（含 019172 1元/暂停，10 处「联接」标红）、切标普500 6 行（4 处「联接」），7 列含暂停/限额/费率/近1年/规模/误差',
        q1.n === 17 && q1.h === 7 && q1.lk === 10 && /019172/.test(q1.t) && /1元/.test(q1.t) && /暂停/.test(q1.t) && q2.n === 6 && q2.on === 'sp' && q2.lk === 4 && /017641/.test(q2.t) && q2.html.includes('博时标普500<span class="lk">联接</span>E') && q2.lkColor === 'rgb(209, 36, 47)', JSON.stringify({ q1, q2: { ...q2, html: undefined } }).slice(0, 600));
      check('U-10', '额度表单位统一：代销/直销均为「N元 / 暂停 / —」，跟踪误差全部带 %（纳指标普均无裸数字）',
        [...q2.lim, ...q2.dir].every(s => /^(\d+元|暂停|—)$/.test(s)) && q2.te.every(s => /^\d+\.\d{2}%$/.test(s)) && q2.te.length === 6,
        JSON.stringify({ lim: q2.lim, dir: q2.dir, te: q2.te }).slice(0, 400));
      // 额度表排序：基金列拼音 / 数值列降序升序 / 暂停最低 / 排序状态持久化
      await B.eval(`document.querySelector('#quotaChips .chip[data-qcat="ndx"]').click()`);
      await sleep(200);
      const qMeta = await evalJson(`const rows=[...document.querySelectorAll('#quotaBody tr')];
        return {lim:rows.map(r=>r.children[1].textContent.trim()), dir:rows.map(r=>r.children[2].textContent.trim()), te:rows.map(r=>r.children[6].textContent.trim()),
          lk:document.querySelectorAll('#quotaBody .lk').length, lkTxt:[...document.querySelectorAll('#quotaBody .lk')].map(x=>x.textContent),
          lkColor:getComputedStyle(document.querySelector('#quotaBody .lk')).color,
          head:[...document.querySelectorAll('#quotaTbl thead th')].map(t=>t.getAttribute('data-k'))};`);
      check('U-10', '额度表（纳指 17 行）：代销/直销统一带「元」或「暂停」/—，跟踪误差全部带 %，10 处「联接」标红',
        qMeta.lim.every(s => /^(\d+元|暂停|—)$/.test(s)) && qMeta.dir.every(s => /^(\d+元|暂停|—)$/.test(s)) && qMeta.te.every(s => /^\d+\.\d{2}%$/.test(s)) &&
        qMeta.lk === 10 && qMeta.lkTxt.every(s => s === '联接') && qMeta.lkColor === 'rgb(209, 36, 47)' && qMeta.head.join() === 'name,lim,dir,fee,r1y,size,te',
        JSON.stringify(qMeta).slice(0, 500));
      const qSortNow = () => evalJson(`const rows=[...document.querySelectorAll('#quotaBody tr')];
        return {lim:rows.map(r=>r.children[1].textContent.trim()), names:rows.map(r=>r.children[0].innerText.split('\\n')[0].trim()),
          sorted:[...document.querySelectorAll('#quotaTbl thead th.sorted')].map(t=>t.getAttribute('data-k')), ui:JSON.parse(localStorage.getItem('nzclean_ui_v1')||'{}').quotaSort||null};`);
      const limScore = s => s === '暂停' ? -1 : (s === '—' ? -Infinity : parseFloat(s));
      await B.eval(`document.querySelector('#quotaTbl thead th[data-k="lim"]').click()`);
      await sleep(200);
      const qs1 = await qSortNow();
      await B.eval(`document.querySelector('#quotaTbl thead th[data-k="lim"]').click()`);
      await sleep(200);
      const qs2 = await qSortNow();
      check('U-14', '额度表点「额度(代销)」降序（纳指 17 行：10元 在前、0元 收尾），再点升序（0元 在前、10元 收尾），th.sorted 高亮，状态存 nzclean_ui_v1.quotaSort',
        qs1.sorted[0] === 'lim' && qs1.ui && qs1.ui.key === 'lim' && qs1.ui.dir === -1 && qs1.lim[0] === '10元' && qs1.lim[qs1.lim.length - 1] === '0元' &&
        qs1.lim.every((v, i, a) => i === 0 || limScore(a[i - 1]) >= limScore(v)) &&
        qs2.lim[0] === '0元' && qs2.lim[qs2.lim.length - 1] === '10元' && qs2.lim.every((v, i, a) => i === 0 || limScore(a[i - 1]) <= limScore(v)) &&
        qs2.ui.dir === 1,
        JSON.stringify({ d: qs1.lim, a: qs2.lim, ui1: qs1.ui, ui2: qs2.ui }).slice(0, 500));
      await B.eval(`document.querySelector('#quotaTbl thead th[data-k="name"]').click()`);
      await sleep(200);
      const qs3 = await qSortNow();
      check('U-14', '额度表点「基金」列头按名称拼音升序（宝盈 → 博时 → 大成 → 广发 …），排序仍对全量 17 行生效',
        qs3.sorted[0] === 'name' && qs3.names.length === 17 && qs3.names[0] === '宝盈纳指' && qs3.names[1] === '博时纳指联接' && qs3.names[2] === '大成纳指联接' && qs3.ui.key === 'name' && qs3.ui.dir === 1,
        JSON.stringify(qs3.names).slice(0, 300));
      // 标普500 表：暂停垫底（纳指 17 行无暂停额度）
      await B.eval(`document.querySelector('#quotaChips .chip[data-qcat="sp"]').click()`);
      await sleep(200);
      const spLimNow = () => evalJson(`return [...document.querySelectorAll('#quotaBody tr')].map(r=>r.children[1].textContent.trim());`);
      await B.eval(`document.querySelector('#quotaTbl thead th[data-k="lim"]').click()`);
      await sleep(200);
      const spD = await spLimNow();
      await B.eval(`document.querySelector('#quotaTbl thead th[data-k="lim"]').click()`);
      await sleep(200);
      const spA = await spLimNow();
      check('U-14', '标普500 额度表点「额度(代销)」：降序 1元 在前、暂停垫底；升序 暂停最低在前、1元 在末',
        spD.length === 6 && spD[0] === '1元' && spD[5] === '暂停' && spA[0] === '暂停' && spA[5] === '1元' &&
        spD.every((v, i, a) => i === 0 || limScore(a[i - 1]) >= limScore(v)) && spA.every((v, i, a) => i === 0 || limScore(a[i - 1]) <= limScore(v)),
        JSON.stringify({ d: spD, a: spA }));

      // 估值 tab
      B.reset();
      await B.eval(`document.querySelector('#bnav button[data-tab="val"]').click()`);
      const valOk = await B.waitFor(`document.querySelectorAll('#valBody .card').length>=3`, 25000);
      await B.waitFor(`(()=>{const cs=document.querySelectorAll('#valBody .card .vchart'); if(cs.length<3) return false; for(let i=0;i<cs.length;i++) if(!cs[i].querySelector('svg')) return false; return true;})()`, 25000);
      docSeq.push(await docNow());
      const valSnapExpr = `const cards=[...document.querySelectorAll('#valBody .card')];
        return {n:cards.length, texts:cards.map(c=>c.textContent.replace(/\\s+/g,' ').slice(0,150)),
          cards:cards.map(c=>{
            const rows=[...c.querySelectorAll('.row')].map(r=>r.textContent.replace(/\\s+/g,' ').trim());
            const drow=[...c.querySelectorAll('.row')].find(r=>/数据日期/.test(r.textContent));
            const vr=c.querySelector('.vranges');
            return {ct:(c.querySelector('.ct')||{}).textContent||'', big:((c.querySelector('.big')||{}).textContent||'').replace(/\\s+/g,' ').trim(),
              rows:rows.slice(0,3), date:drow?drow.querySelector('b').textContent.trim():'',
              vcid:vr?vr.getAttribute('data-vcid'):null, chipOn:c.querySelector('.rchip.on')?c.querySelector('.rchip.on').textContent:null,
              chips:vr?vr.querySelectorAll('.rchip').length:0, nSvg:c.querySelectorAll('.vchart svg').length, nPath:c.querySelectorAll('.vchart path').length,
              nThr:c.querySelectorAll('.vchart .thr30').length, read:((c.querySelector('.vread')||{}).textContent||'').replace(/\\s+/g,' ').trim(),
              vnote:((c.querySelector('.vnote')||{}).textContent||'')};
          }),
          thrStroke:(function(){var e=document.querySelector('#valBody .thr30'); return e?getComputedStyle(e).stroke:'';})(),
          legend:[...document.querySelectorAll('#valBody .vlegend')].map(x=>x.textContent.replace(/\\s+/g,' ').trim()),
          charts:[...document.querySelectorAll('#valBody .vchart svg')].map(s=>s.querySelectorAll('path').length)};`;
      const vs = await evalJson(valSnapExpr);
      check('U-10', '估值 tab：纳指100 / 标普500 / VIX 三张卡竖排，含 PE、分位、远期 PE、指数，不出现全 —', !!valOk && vs.n === 3 && /纳斯达克100/.test(vs.texts[0]) && /标普500/.test(vs.texts[1]) && /VIX/.test(vs.texts[2]) && /分位/.test(vs.texts.join('')) && !vs.cards.every(x => x.big.startsWith('—')), JSON.stringify(vs).slice(0, 500));
      check('U-10', '三卡各带 SVG 曲线（纳指/标普 2 条 path = 点位+PE，VIX 1 条 + 30 极度恐慌红线），区间按钮各 4 个、默认近3年',
        vs.cards.every(c => c.nSvg === 1 && c.chips === 4 && c.chipOn === '近3年') && vs.cards[0].nPath === 2 && vs.cards[1].nPath === 2 && vs.cards[2].nPath === 1 && vs.cards[2].nThr === 1 && vs.cards[0].nThr === 0 && vs.thrStroke === 'rgb(209, 36, 47)' && vs.legend[2].includes('30 极度恐慌线') && vs.legend[1].includes('PE(TTM)') && vs.legend[0].includes('指数点位'),
        JSON.stringify({ cards: vs.cards.map(c => ({ vcid: c.vcid, nPath: c.nPath, nThr: c.nThr, chips: c.chips, chipOn: c.chipOn })), thrStroke: vs.thrStroke, legend: vs.legend }).slice(0, 500));
      check('U-10', '默认读数与卡片按最新 PE 日期对齐（日期 / PE 值一致），并带近3年区间分位标签；PE 曲线保留原始采样（vnote）',
        vs.cards[0].read.startsWith(vs.cards[0].date) && vs.cards[0].read.includes('PE 22.59') && vs.cards[0].read.includes('近3年 PE 分位') && vs.cards[0].vnote.includes('周频（截至 2026-05-06）→ 日频（2026-05-11 起）') &&
        vs.cards[1].read.startsWith(vs.cards[1].date) && vs.cards[1].read.includes('PE 23.86') && vs.cards[1].read.includes('近3年 PE 分位') && vs.cards[1].vnote.includes('月频（截至 2026-03-01）→ 日频（2026-05-08 起）') &&
        vs.cards[2].read.includes('VIX 14.82') && vs.cards[2].read.includes('近3年分位') && vs.cards[2].vnote === '',
        JSON.stringify(vs.cards.map(c => ({ read: c.read, date: c.date, vnote: c.vnote }))).slice(0, 500));
      check('U-10', '估值 tab 才请求 historyofmarket.com（forward-pe / vix / price）与 usNDX,usINX', 
        ['ndx/forward-pe.json', 'sp500/forward-pe.json', 'sp500/vix.json', 'ndx/price.json', 'sp500/price.json'].every(p => B.requests.some(u => u.includes('/api/' + p))) && B.requests.some(u => /qt\.gtimg\.cn\/q=usNDX,usINX/.test(u)),
        B.requests.filter(u => /historyofmarket|usNDX/.test(u)).map(u => u.replace(/[?&]_=\d+/, '')).join(' ; ').slice(0, 600));
      // 区间不联动：纳指切近1年，只影响纳指
      await B.eval(`(function(){var v=document.querySelector('.vranges[data-vcid="ndx"]'); Array.from(v.querySelectorAll('.rchip')).find(x=>x.textContent==='近1年').click();})()`);
      await sleep(1800);
      const vs1 = await evalJson(valSnapExpr);
      check('U-10', '区间互不联动：纳指点「近1年」→ 仅纳指变（分位标签 近1年、读数 近1年 PE 分位、chip 高亮），标普 / VIX 仍近3年',
        vs1.cards[0].chipOn === '近1年' && /^近1年 PE 分位/.test(vs1.cards[0].rows[0]) && vs1.cards[0].read.includes('近1年 PE 分位') &&
        vs1.cards[1].chipOn === '近3年' && /^近3年 PE 分位/.test(vs1.cards[1].rows[0]) && vs1.cards[2].chipOn === '近3年' && vs1.cards[2].rows[0].startsWith('近3年分位'),
        JSON.stringify(vs1.cards.map(c => ({ vcid: c.vcid, chipOn: c.chipOn, row0: c.rows[0], read: c.read }))).slice(0, 600));
      check('U-10', '分位随各自区间重算：纳指近1年 PE 分位 ≠ 近3年分位（卡片与读数一致），且曲线仍在',
        vs1.cards[0].rows[0] !== vs.cards[0].rows[0] && vs1.cards[0].read !== vs.cards[0].read && vs1.cards[0].nSvg === 1 && vs1.cards[0].nPath === 2,
        vs.cards[0].rows[0] + ' -> ' + vs1.cards[0].rows[0] + ' ; ' + vs.cards[0].read + ' -> ' + vs1.cards[0].read);
      // 悬停 / 移出
      const hov = await B.eval(`(function(){var el=document.getElementById('vchart-ndx'), w=el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointermove',{clientX:w.left+w.width*0.5, pointerType:'mouse', bubbles:true}));
        var t1=document.getElementById('vread-ndx').textContent.replace(/\\s+/g,' ').trim(); var v1=el.querySelector('.xh').getAttribute('visibility');
        el.dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse', bubbles:true}));
        var t2=document.getElementById('vread-ndx').textContent.replace(/\\s+/g,' ').trim(); return JSON.stringify({t1, t2, v1});})()`);
      const hv = JSON.parse(hov);
      check('U-10', '悬停纳指曲线中部出现十字线并显示该日读数（含点位/PE/近1年分位，日期不同于默认）；移出后恢复默认读数且十字线隐藏',
        hv.v1 === 'visible' && /^2026-0[1-9]|^2025-/.test(hv.t1) && hv.t1 !== hv.t2 && /点位 .* PE .*近1年 PE 分位/.test(hv.t1) && hv.t2 === vs1.cards[0].read,
        hov.slice(0, 400));
      // 再点 VIX 近5年
      await B.eval(`(function(){var v=document.querySelector('.vranges[data-vcid="vix"]'); Array.from(v.querySelectorAll('.rchip')).find(x=>x.textContent==='近5年').click();})()`);
      await sleep(1800);
      const vs2 = await evalJson(valSnapExpr);
      check('U-10', '再点 VIX「近5年」→ 仅 VIX 变（近5年分位/样本数），纳指保持近1年、标普仍近3年；VIX 30 红线仍在',
        vs2.cards[2].chipOn === '近5年' && vs2.cards[2].rows[0].startsWith('近5年分位（') && vs2.cards[2].read.includes('近5年分位') && vs2.cards[2].nThr === 1 &&
        vs2.cards[0].chipOn === '近1年' && vs2.cards[1].chipOn === '近3年',
        JSON.stringify(vs2.cards.map(c => ({ vcid: c.vcid, chipOn: c.chipOn, row0: c.rows[0] }))).slice(0, 500));

      // 回到主表
      await B.eval(`document.querySelector('#bnav button[data-tab="main"]').click()`);
      await sleep(800);
      const backMain = await B.eval(`document.querySelectorAll('#mainBody tr').length===20 && !document.querySelector('#pane-main').hidden`);
      docSeq.push(await docNow());
      check('U-10', '5 个 tab 点一遍后回到主表仍正常', backMain === true);
      check('U-10', '说明与口径随 tab 切换，仅显示当前页 pane（main → rank → arb → quota → val → main）', docSeq.join(',') === 'main,rank,arb,quota,val,main', docSeq.join(','));
      check('U-10', '全流程无未捕获异常 / console.error', B.exceptions.length === 0 && B.consoleErrors.length === 0, JSON.stringify([...B.exceptions, ...B.consoleErrors].slice(0, 5)));
    } catch (e) { check('U-10', '手机 360px 全流程执行', false, e.stack); }

    /* ---------- U-16 设置持久化 ---------- */
    try {
      await B.setMobile(MOBILE_UA);
      await B.goto(FILE_URL);
      await B.eval(`localStorage.removeItem('nzclean_ui_v1')`);
      await B.goto(FILE_URL);
      const ready16 = await B.waitFor(`(()=>{const tr=document.querySelector('#mainBody tr'); if(!tr) return false; return document.querySelectorAll('#mainBody tr').length===20 && tr.children[1].textContent.trim()!=='—' && /休市·未修正|期货 [+-]\\d/.test(tr.children[4].textContent);})()`, 30000);
      const def16 = await evalJson(`const rows=[...document.querySelectorAll('#mainBody tr')];
        const prems=rows.map(t=>{const m=/^([+-]?\\d+\\.\\d{2})%/.exec(t.children[4].textContent.trim()); return m?parseFloat(m[1]):null;});
        return {sorted:[...document.querySelectorAll('#mainTbl thead th.sorted')].map(t=>t.getAttribute('data-k')), prems, mainVis:!document.querySelector('#pane-main').hidden};`);
      const nn16 = def16.prems.filter(x => x != null), fn16 = def16.prems.indexOf(null);
      const premDesc16 = nn16.length >= 10 && nn16.every((x, i, a) => i === 0 || a[i - 1] >= x) && (fn16 < 0 || def16.prems.slice(fn16).every(x => x == null));
      check('U-16', '清空本地 UI 设置后首次打开即为默认：主表按实时溢价率降序（th.sorted=prem），无值沉底',
        !!ready16 && def16.mainVis && def16.sorted.join() === 'prem' && premDesc16, JSON.stringify({ sorted: def16.sorted, prems: def16.prems.slice(0, 6) }));

      // 逐项设置：主表按现价升序、排行按近1年降序、套利按银河申购费降序、估值 纳指近1年 / 标普近3年 / VIX 近5年
      await B.eval(`document.querySelector('#mainTbl thead th[data-k="price"]').click()`);
      await sleep(150);
      await B.eval(`document.querySelector('#mainTbl thead th[data-k="price"]').click()`);
      await sleep(150);
      await B.eval(`document.querySelector('#bnav button[data-tab="rank"]').click()`);
      const r16ok = await B.waitFor(`(()=>{const rows=document.querySelectorAll('#rankBody tr'); return rows.length>=100 && rows[0].children[1].textContent.trim()!=='—';})()`, 45000);
      await B.eval(`document.querySelector('#rankTbl thead th[data-k="r1y"]').click()`);
      await sleep(300);
      await B.eval(`document.querySelector('#bnav button[data-tab="arb"]').click()`);
      const a16ok = await B.waitFor(`(()=>{const rows=document.querySelectorAll('#arbBody tr'); return rows.length>=20 && rows[0].children[1].textContent.trim()!=='—';})()`, 45000);
      await B.eval(`document.querySelector('#arbTbl thead th[data-k="fee"]').click()`);
      await sleep(300);
      await B.eval(`document.querySelector('#bnav button[data-tab="val"]').click()`);
      await B.waitFor(`document.querySelectorAll('#valBody .card .vchart svg').length>=3`, 25000);
      await B.eval(`Array.from(document.querySelectorAll('.vranges[data-vcid="ndx"] .rchip')).find(x=>x.textContent==='近1年').click()`);
      await sleep(1500);
      await B.eval(`Array.from(document.querySelectorAll('.vranges[data-vcid="vix"] .rchip')).find(x=>x.textContent==='近5年').click()`);
      await sleep(1500);
      const saved16 = await evalJson(`const u=JSON.parse(localStorage.getItem('nzclean_ui_v1')||'{}');
        return {tab:u.tab, mainSort:u.mainSort, rankSort:u.rankSort, arbSort:u.arbSort, valRanges:u.valRanges, chips:[...document.querySelectorAll('#valBody .card .rchip.on')].map(x=>x.textContent)};`);
      check('U-16', '设置写入 nzclean_ui_v1：mainSort/rankSort/arbSort/valRanges 与估值三卡当前区间（近1年/近3年/近5年）',
        !!r16ok && !!a16ok && saved16.tab === 'val' && saved16.mainSort && saved16.mainSort.key === 'price' && saved16.mainSort.dir === 1 &&
        saved16.rankSort && saved16.rankSort.key === 'r1y' && saved16.rankSort.dir === -1 && saved16.arbSort && saved16.arbSort.key === 'fee' && saved16.arbSort.dir === -1 &&
        saved16.valRanges && saved16.valRanges.ndx === '1y' && saved16.valRanges.spx === '3y' && saved16.valRanges.vix === '5y' &&
        saved16.chips.join() === '近1年,近3年,近5年',
        JSON.stringify(saved16).slice(0, 500));

      // 刷新（重新打开同一地址）
      await B.goto(FILE_URL);
      const reVal = await B.waitFor(`(()=>{const cs=document.querySelectorAll('#valBody .card .rchip.on'); return !document.querySelector('#pane-val').hidden && cs.length===3;})()`, 25000);
      const rv = await evalJson(`const cards=[...document.querySelectorAll('#valBody .card')];
        return {mainVis:!document.querySelector('#pane-main').hidden, valVis:!document.querySelector('#pane-val').hidden,
          chips:cards.map(c=>(c.querySelector('.rchip.on')||{}).textContent||''),
          rows0:cards.map(c=>((c.querySelector('.row')||{}).textContent||'').replace(/\\s+/g,' ').trim()),
          head:[...document.querySelectorAll('#valBody .card .vranges')].map(v=>v.getAttribute('data-vcid'))};`);
      check('U-16', '刷新后自动回到上次的估值页，纳指/标普/VIX 区间保持 近1年/近3年/近5年（卡片分位标签同步）',
        !!reVal && rv.valVis && !rv.mainVis && rv.head.join() === 'ndx,spx,vix' && rv.chips.join() === '近1年,近3年,近5年' &&
        /^近1年 PE 分位/.test(rv.rows0[0]) && /^近3年 PE 分位/.test(rv.rows0[1]) && rv.rows0[2].startsWith('近5年分位'),
        JSON.stringify(rv).slice(0, 500));

      // 主表：刷新后仍按现价升序（数据到位后自动重排）
      await B.eval(`document.querySelector('#bnav button[data-tab="main"]').click()`);
      await B.waitFor(`(()=>{const tr=document.querySelector('#mainBody tr'); return !!tr && tr.children[1].textContent.trim()!=='—';})()`, 25000);
      const rm = await evalJson(`const rows=[...document.querySelectorAll('#mainBody tr')];
        const v=rows.map(t=>parseFloat(t.children[1].textContent));
        return {sorted:[...document.querySelectorAll('#mainTbl thead th.sorted')].map(t=>t.getAttribute('data-k')), v, asc:v.every((x,i,a)=>i===0||a[i-1]<=x), n:rows.length};`);
      check('U-16', '刷新后主表仍按现价升序（th.sorted=price，20 行价格非降）', rm.n === 20 && rm.sorted.join() === 'price' && rm.asc, JSON.stringify(rm).slice(0, 400));

      // 排行：刷新后仍按近1年降序
      await B.eval(`document.querySelector('#bnav button[data-tab="rank"]').click()`);
      await B.waitFor(`(()=>{const rows=document.querySelectorAll('#rankBody tr'); return rows.length>=100 && rows[0].children[1].textContent.trim()!=='—';})()`, 45000);
      const rr = await evalJson(`const rows=[...document.querySelectorAll('#rankBody tr')];
        const txt=rows.map(t=>t.children[6].textContent.trim());
        const v=txt.map(s=>parseFloat(s));
        const nums=v.filter(x=>!isNaN(x));
        return {sorted:[...document.querySelectorAll('#rankTbl thead th.sorted')].map(t=>t.getAttribute('data-k')), txt:txt.slice(0,6), nums:nums.length, desc:nums.length>=50 && nums.every((x,i,a)=>i===0||a[i-1]>=x)};`);
      check('U-16', '刷新后排行仍按近1年降序（th.sorted=r1y）', rr.sorted.join() === 'r1y' && rr.desc, JSON.stringify(rr).slice(0, 400));

      // 套利：刷新后仍按银河申购费降序
      await B.eval(`document.querySelector('#bnav button[data-tab="arb"]').click()`);
      await B.waitFor(`(()=>{const rows=document.querySelectorAll('#arbBody tr'); return rows.length>=20 && rows[0].children[1].textContent.trim()!=='—' && rows[0].children[6].textContent.trim()!=='…';})()`, 45000);
      const ra = await evalJson(`const rows=[...document.querySelectorAll('#arbBody tr')];
        const txt=rows.map(t=>t.children[7].textContent.trim());
        const v=txt.map(s=>parseFloat(s));
        const nums=v.filter(x=>!isNaN(x));
        return {sorted:[...document.querySelectorAll('#arbTbl thead th.sorted')].map(t=>t.getAttribute('data-k')), txt:txt.slice(0,6), nums:nums.length, desc:nums.length>=20 && nums.every((x,i,a)=>i===0||a[i-1]>=x)};`);
      check('U-16', '刷新后套利仍按银河申购费降序（th.sorted=fee）', ra.sorted.join() === 'fee' && ra.desc, JSON.stringify(ra).slice(0, 400));
      check('U-16', '持久化流程无未捕获异常', B.exceptions.length === 0, JSON.stringify(B.exceptions.slice(0, 3)));

      // 复位，避免影响后续用例
      await B.eval(`localStorage.removeItem('nzclean_ui_v1')`);
      await B.eval(`document.querySelector('#bnav button[data-tab="main"]').click()`);
      await B.goto(FILE_URL);
      await sleep(500);
    } catch (e) { check('U-16', '设置持久化执行', false, e.stack); }

    /* ---------- U-08 新增份额 B/C（临时目录副本） ---------- */
    try {
      await B.setMobile(MOBILE_UA);
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nz-test-site-'));
      fs.copyFileSync(INDEX, path.join(tmpDir, 'index.html'));
      const tmpUrl = toUrl(path.join(tmpDir, 'index.html'));
      const selShareCell = `(()=>{const tr=[...document.querySelectorAll('#mainBody tr')].find(t=>t.getAttribute('data-code')==='513100'); return tr?tr.children[7].textContent.trim():'';})()`;
      await B.goto(tmpUrl);
      // 先等一轮请求落定，再清本地记录重载（避免在途请求回写缓存）
      await B.waitFor(`(()=>{const tr=document.querySelector('#mainBody tr'); return !!tr && tr.children[1].textContent.trim()!=='—' && tr.children[14].textContent.trim()!=='—';})()`, 30000);
      await B.eval(`localStorage.clear()`);
      await B.goto(tmpUrl);
      const cFirst = await B.waitFor(`${selShareCell}.includes('首次记录')`, 25000);
      await B.waitFor(`(()=>{try{return !!JSON.parse(localStorage.getItem('nzclean_shareobs_v1')||'{}')['513100'];}catch(e){return false;}})()`, 4000);
      const todayB = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      const y = new Date(Date.now() + 8 * 3600e3 - 86400e3).toISOString().slice(0, 10);
      const sh1 = await evalJson(`return {st:document.querySelector('#sharesTxt').textContent, cell:${selShareCell}, obs:JSON.parse(localStorage.getItem('nzclean_shareobs_v1')||'{}'), seen:JSON.parse(localStorage.getItem('nzclean_shareseen_v1')||'{}')};`);
      const rec = sh1.obs['513100'];
      check('U-08', '无 shares.js：状态条 = 「份额：MM-DD 获取（本地记录）」，513100 新增份额 — + 首次记录，写入观察记录 {shares, seenAt, firstSeen} 与 shareSeen=今天',
        !!cFirst && sh1.st === '份额：' + todayB.slice(5) + ' 获取（本地记录）' && /^—\s*首次记录$/.test(sh1.cell) && rec && rec.shares > 100000 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(rec.seenAt) && !!rec.firstSeen && sh1.seen.lastDate === todayB,
        JSON.stringify({ st: sh1.st, cell: sh1.cell, rec, seen: sh1.seen }).slice(0, 500));
      // 模拟「昨天获取过份额」：shareSeen 设为昨天 + 观察记录改为「昨天 14:00、份额少 100 万份」→ 重开
      const mod = { ...sh1.obs, '513100': { ...rec, shares: +(rec.shares - 100).toFixed(2), seenAt: y + ' 14:00', firstSeen: y + ' 09:00' } };
      await B.eval(`localStorage.setItem('nzclean_shareobs_v1', ${JSON.stringify(JSON.stringify(mod))}); localStorage.setItem('nzclean_shareseen_v1', ${JSON.stringify(JSON.stringify({ lastDate: y }))}); 1`);
      await B.goto(tmpUrl);
      const cMulti = await B.waitFor(`${selShareCell}.includes('较观察日')`, 25000);
      await B.waitFor(`(()=>{try{const r=JSON.parse(localStorage.getItem('nzclean_shareobs_v1')||'{}')['513100']; const ss=JSON.parse(localStorage.getItem('nzclean_shareseen_v1')||'{}'); return !!r && String(r.seenAt).startsWith('${todayB}') && ss.lastDate === '${todayB}';}catch(e){return false;}})()`, 4000);
      const sh2 = await evalJson(`return {st:document.querySelector('#sharesTxt').textContent, cell:${selShareCell}, obs:JSON.parse(localStorage.getItem('nzclean_shareobs_v1')||'{}')['513100'], seen:JSON.parse(localStorage.getItem('nzclean_shareseen_v1')||'{}')};`);
      check('U-08', 'C 源跨日再开：状态条显示上次获取日期 ' + y.slice(5) + '，新增 = 当前 − 上次观察 = +100万，副标 较观察日 ' + y.slice(5) + '（跨 1 天）；shareSeen 本次写回今天',
        !!cMulti && sh2.st === '份额：' + y.slice(5) + ' 获取（本地记录）' && /^\+100万\s*较观察日 \d\d-\d\d（跨 1 天）$/.test(sh2.cell) && sh2.cell.includes(y.slice(5)) && sh2.obs && sh2.obs.seenAt.startsWith(todayB) && sh2.obs.shares === rec.shares && sh2.obs.baseShares === +(rec.shares - 100).toFixed(2) && sh2.obs.curDay === todayB && sh2.seen.lastDate === todayB,
        JSON.stringify({ st: sh2.st, cell: sh2.cell, obs: sh2.obs, seen: sh2.seen }).slice(0, 500));
      // 放入有效 shares.js → 优先 B 源；状态条只显示「MM-DD 获取」（不含 shares.js），单元格副标为数据期
      fs.copyFileSync(path.join(SITE, 'shares.js'), path.join(tmpDir, 'shares.js'));
      const sharesObj = JSON.parse(fs.readFileSync(path.join(SITE, 'shares.js'), 'utf8').replace(/^window\.SHARES\s*=\s*/, '').replace(/;\s*$/, ''));
      const period = sharesObj.prevDate.slice(5) + '→' + sharesObj.latestDate.slice(5);
      await B.eval(`localStorage.setItem('nzclean_shareseen_v1', ${JSON.stringify(JSON.stringify({ lastDate: y }))}); 1`);
      await B.goto(tmpUrl);
      const cB = await B.waitFor(`document.querySelector('#sharesTxt').textContent.startsWith('份额：${y.slice(5)} 获取') && ${selShareCell}.includes('→')`, 25000);
      await B.waitFor(`(()=>{try{return JSON.parse(localStorage.getItem('nzclean_shareseen_v1')||'{}').lastDate === '${todayB}';}catch(e){return false;}})()`, 4000);
      const sh3 = await evalJson(`return {st:document.querySelector('#sharesTxt').textContent, cell:${selShareCell}, seen:JSON.parse(localStorage.getItem('nzclean_shareseen_v1')||'{}')};`);
      const expDelta = sharesObj.latest['513100'] - sharesObj.prev['513100'];
      const expTxt = (expDelta === 0 ? '0' : (expDelta > 0 ? '+' : '-') + (Math.abs(expDelta) >= 100 ? Math.round(Math.abs(expDelta)) + '万' : Math.abs(expDelta).toFixed(2) + '万'));
      check('U-08', '放入 shares.js：优先 B 源，状态条 = 份额：' + y.slice(5) + ' 获取（不含 shares.js 字样），副标显示数据期 ' + period + '，新增 = latest − prev',
        !!cB && sh3.st === '份额：' + y.slice(5) + ' 获取' && !/shares\.js/.test(sh3.st) && sh3.cell.startsWith(expTxt + period) && sh3.seen.lastDate === todayB,
        JSON.stringify({ st: sh3.st, cell: sh3.cell, expTxt, period }).slice(0, 400));
      // 无效/超时 shares.js → 回退 C
      fs.writeFileSync(path.join(tmpDir, 'shares.js'), 'window.SHARES = {};\n', 'utf8');
      await B.goto(tmpUrl);
      const cBack = await B.waitFor(`/^份额：\\d\\d-\\d\\d 获取（本地记录）$/.test(document.querySelector('#sharesTxt').textContent) && ${selShareCell}.includes('较观察日')`, 25000);
      const sh4 = await evalJson(`return {st:document.querySelector('#sharesTxt').textContent, cell:${selShareCell}};`);
      check('U-08', 'shares.js 无效/未定义 window.SHARES → 自动回退 C 源（状态条带「本地记录」），原观察记录仍生效',
        !!cBack && /^份额：\d\d-\d\d 获取（本地记录）$/.test(sh4.st) && /较观察日 \d\d-\d\d（跨 1 天）/.test(sh4.cell), JSON.stringify(sh4).slice(0, 300));
      check('U-08', 'U-08 流程无未捕获异常', B.exceptions.length === 0, JSON.stringify(B.exceptions.slice(0, 3)));
    } catch (e) { check('U-08', 'U-08 执行', false, e.stack); }
    finally { try { tmpDir && fs.rmSync(tmpDir, { recursive: true, force: true }); tmpDir = null; } catch (e) {} }

    /* ---------- U-15 localStorage 被禁用 ---------- */
    try {
      await B.setMobile(MOBILE_UA);
      const { identifier } = await B.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `['getItem','setItem','removeItem','clear'].forEach(k=>{ Storage.prototype[k]=function(){ throw new DOMException('denied','SecurityError'); }; });`,
      });
      await B.goto(FILE_URL);
      const ok15 = await B.waitFor(`!document.querySelector('#lsWarn').hidden && document.querySelectorAll('#mainBody tr').length===20 && document.querySelector('#mainBody tr').children[1].textContent.trim()!=='—'`, 30000);
      const s15 = await evalJson(`return {warnHidden:document.querySelector('#lsWarn').hidden, warn:document.querySelector('#lsWarn').textContent.trim(), rows:document.querySelectorAll('#mainBody tr').length, px:document.querySelector('#mainBody tr').children[1].textContent.trim(), conn:document.querySelector('#connTxt').textContent, bodyLen:document.body.innerText.length};`);
      check('U-15', '禁用 localStorage：顶部提示「本浏览器不允许本地存储，自选和份额累计不可用」，行情仍正常显示', !!ok15 && s15.warnHidden === false && s15.warn === '本浏览器不允许本地存储，自选和份额累计不可用' && s15.rows === 20 && s15.px !== '—' && s15.bodyLen > 200, JSON.stringify(s15));
      check('U-15', '禁用 localStorage 时无未捕获异常', B.exceptions.length === 0, JSON.stringify(B.exceptions.slice(0, 3)));
      await B.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    } catch (e) { check('U-15', 'U-15 执行', false, e.stack); }

    /* ---------- U-11 断网刷新 ---------- */
    try {
      await B.setMobile(MOBILE_UA);
      await B.goto(FILE_URL);
      await B.setOffline(true);
      await B.goto(FILE_URL);
      const ok11 = await B.waitFor(`document.querySelectorAll('#mainBody tr').length===20 && document.querySelector('#connTxt').textContent==='获取失败' && document.querySelector('#mainBody tr').children[1].textContent.trim()==='—'`, 30000);
      const s11 = await evalJson(`return {rows:document.querySelectorAll('#mainBody tr').length, px:document.querySelector('#mainBody tr').children[1].textContent.trim(), conn:document.querySelector('#connTxt').textContent, qt:document.querySelector('#quoteTime').textContent, fut:document.querySelector('#futBar').textContent, idx:[document.querySelector('#idxNdx').textContent, document.querySelector('#idxInx').textContent, document.querySelector('#idxDji').textContent], title:document.title, visible:document.body.innerText.length, cells:[...document.querySelectorAll('#mainBody tr')[0].children].map(t=>t.textContent.trim())};`);
      check('U-11', '断网：不白屏，20 行仍在，现价/报价时间显示 —，连接状态“获取失败”，期货条与指数条全 —', !!ok11 && s11.title === '纳指/标普 QDII 看板' && s11.rows === 20 && s11.px === '—' && s11.conn === '获取失败' && s11.qt === '—' && /^纳指期货 — · 标普期货 — · 道指期货 —$/.test(s11.fut) && s11.idx.every(t => t === '—') && s11.visible > 200 && !/NaN|undefined/.test(s11.cells.join('|')), JSON.stringify(s11).slice(0, 500));
      check('U-11', '断网时无未捕获异常', B.exceptions.length === 0, JSON.stringify(B.exceptions.slice(0, 3)));
      await B.setOffline(false);
    } catch (e) { check('U-11', 'U-11 执行', false, e.stack); }

    /* ---------- PC Chrome 直接 file://：优雅降级提示 ---------- */
    try {
      await B.setMobile(DESKTOP_UA);
      await B.goto(FILE_URL);
      await B.waitFor(`(()=>{const tr=document.querySelector('#mainBody tr'); if(!tr) return false; return tr.children[1].textContent.trim()!=='—' && (tr.children[14].textContent.trim()!=='—' || !document.querySelector('#emWarn').hidden);})()`, 30000);
      await B.eval(`localStorage.clear()`); // 清掉手机测试缓存的净值/阶段涨幅，确保真实走一次东财请求
      await B.goto(FILE_URL);
      const blockOk = await B.waitFor(`!document.querySelector('#emWarn').hidden && document.querySelectorAll('#mainBody tr').length===20 && document.querySelector('#mainBody tr').children[1].textContent.trim()!=='—'`, 30000);
      const sb = await evalJson(`return {emHidden:document.querySelector('#emWarn').hidden, em:document.querySelector('#emWarn').textContent.trim(), rows:document.querySelectorAll('#mainBody tr').length, px:document.querySelector('#mainBody tr').children[1].textContent.trim(), state:document.querySelector('#mainBody tr').children[4].textContent.trim()};`);
      check('PC-01', '桌面 Chrome/Edge 直接 file://：顶部出现引导提示（用 start_page.bat），主表行情仍显示', !!blockOk && sb.emHidden === false && /start_page\.bat/.test(sb.em) && sb.rows === 20 && /^\d+\.\d{3}$/.test(sb.px), JSON.stringify(sb));
      await B.eval(`document.querySelector('#bnav button[data-tab="rank"]').click()`);
      const rankBlocked = await B.waitFor(`/东财接口被当前浏览器限制/.test(document.querySelector('#rankStatus').textContent)`, 25000);
      check('PC-01', '桌面 Chrome/Edge 直连被限制时，排行给出明确提示而非空白/白屏', !!rankBlocked, await B.eval(`document.querySelector('#rankStatus').textContent`));
    } catch (e) { check('PC-01', 'PC 直连降级执行', false, e.stack); }

    /* ---------- PC 经本地服务：东财数据正常 ---------- */
    try {
      server = spawn('python', [path.join(ROOT, 'tools', 'serve.py'), '--port', String(PROXY_PORT), '--no-open'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let up = false;
      for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/`); if (r.ok) { up = true; break; } } catch (e) {}
        await sleep(250);
      }
      if (!up) throw new Error('tools/serve.py 启动失败');
      await B.setMobile(DESKTOP_UA);
      await B.goto(`http://127.0.0.1:${PROXY_PORT}/`);
      const okP = await B.waitFor(`(()=>{const tr=document.querySelector('#mainBody tr'); if(!tr||tr.children.length<20) return false; return document.querySelectorAll('#mainBody tr').length===20 && tr.children[1].textContent.trim()!=='—' && /休市·未修正|期货 [+-]\\d/.test(tr.children[4].textContent) && tr.children[14].textContent.trim()!=='—';})()`, 30000);
      const sp = await evalJson(`const tr=document.querySelector('#mainBody tr'); return {emHidden:document.querySelector('#emWarn').hidden, rows:document.querySelectorAll('#mainBody tr').length, r0:[...tr.children].map(t=>t.textContent.trim()), shares:document.querySelector('#sharesTxt').textContent};`);
      check('PC-02', '桌面 Edge 经 tools/serve.py 打开：无受限提示，净值/期货修正/区间收益/份额全部正常',
        !!okP && sp.emHidden === true && sp.rows === 20 && sp.r0.length === 20 && /休市·未修正|期货 [+-]\d/.test(sp.r0[4]) && /^[+-]\d+\.\d{2}%$/.test(sp.r0[14]) && sp.r0[19] !== '—' && /^份额：\d\d-\d\d 获取$/.test(sp.shares), JSON.stringify(sp).slice(0, 500));
      check('PC-02', '经本地服务打开无未捕获异常', B.exceptions.length === 0, JSON.stringify(B.exceptions.slice(0, 3)));
    } catch (e) { check('PC-02', 'PC 经本地服务执行', false, e.stack); }
  } finally {
    try { server && server.kill(); } catch (e) {}
    await B.close();
  }
}

if (fs.existsSync(EDGE)) {
  await browserTests();
} else {
  check('BROWSER', 'Edge 浏览器可用', false, '未找到 ' + EDGE);
}

/* =====================================================================
 * 汇总
 * ===================================================================== */
const passed = results.filter(r => r.ok).length;
const failed = results.filter(r => !r.ok);
console.log('\n================ 测试汇总 ================');
console.log(`共 ${results.length} 项：通过 ${passed}，失败 ${failed.length}`);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(`  - [${f.id}] ${f.name}${f.detail ? ' :: ' + f.detail.slice(0, 400) : ''}`);
}
process.exit(failed.length ? 1 : 0);
