const store = require('../store/db');
const { fetchRecentList } = require('../core/collect');
const { checkRecent, buyOne } = require('../core/autobuy');
const { computeUsable } = require('../core/budget');
const { isMechCard, buildDetailUrl } = require('../core/helpers');
const { mtFetch } = require('../core/mtfetch');
const { buyCard } = require('../core/buy');
const push = require('../push/notify');

let roundTimer = null;   // null=已停 / 'running'=首轮跑中 / Timeout 对象=已调度
let running = false;
let scheduleGen = 0;     // 调度代际：stop/start 各 +1；旧链发现代际过期即自灭，保证任何时刻只有一条调度链

// 单页条数兜底：实际用 config.listPageSize（单页窗口，调大降漏单概率）
const DEFAULT_PAGE_SIZE = 20;
// 轮间隔下限（秒）：与 PUT /api/config 的校验、index.html 的 min/step 同步——三处必须一起改
const MIN_INTERVAL = 0.1;
// 轮间随机抖动 ±15%（防固定间隔模式识别）
const JITTER = 0.15;

// 组装 deps 给 buyOne/buyCard
function buildDeps(apiKey) {
  return {
    store, apiKey,
    mtFetch: (path, body) => mtFetch(path, body, apiKey),
    notify: push.notify,
    computeUsable, isMechCard, buildDetailUrl,
    buyCard,
    onBudgetExhausted: async (u, stats) => {
      push.notify('budget', { remaining: u.remaining, bonus: u.bonus, pauseThreshold: u.pauseThreshold, bought: stats && stats.bought, autoSpent: stats && stats.autoSpent }).catch(() => {});
      stop();   // 硬停 scheduler（不再轮询），用户需手动「启动」恢复
    },
  };
}

// 写日志隔离：失败仅 warn 返回 null，绝不影响采集/购买主链路；返回行 id 供购买回填。
async function writeRoundLog(row) {
  try { return await store.addRoundLog(row); } catch (e) { console.warn('[round] log write failed: ' + (e && e.message)); return null; }
}

// 解析轮间隔（秒）：intervalSeconds 为主（下限 MIN_INTERVAL，须与 PUT /api/config 的校验一致）；
// 未设时回退 intervalMinutes（分钟，>=1）
function resolveInterval(cfg) {
  const raw = Number(cfg.intervalSeconds);
  if (Number.isFinite(raw) && raw >= MIN_INTERVAL) return raw;
  const rawm = Number(cfg.intervalMinutes);
  return Number.isFinite(rawm) && rawm >= 1 ? rawm * 60 : 60;
}

// 一轮 = 一次挂单流拉取 + 命中即买。出手链路：
//   拿到响应 → 过滤有效卖单 → 阈值判定 → 直接 buyOne（无队列、无轮询等待、buy 前零写库）
//   展示快照 / 日志行 / 游标等落账全部在购买之后，不挡出手。
//   抢不到的撤单在后台跑（不挡下一张）。每张命中的挂单都去买——铁律：不允许加任何可能妨碍 buy 的东西（跳过/延迟/限流/去重）。
//   可见低价盘口每轮试买：filled 成交 / 买不到则 open→后台 cancel（限价安全门保证绝不追高），买到的下轮自然从列表消失。
//   返回 false 表示 key 失效（调度器不应继续）。
async function runRound() {
  if (running) { console.log('[round] already running, skip'); return false; }
  running = true;   // 同步设（防重入），在第一个 await 之前
  try {
    const apiKey = await store.getApiKey();
    if (!apiKey) { console.log('[round] no api key, skip'); return false; }
    await store.set({ isRoundRunning: true });   // 通过检查才设持久化标志
    const st = await store.getAll();             // 轮首快照：本轮判定/预算都用它（成交后就地累加 spent）
    const cfg = st.config || {};
    const ab = cfg.autoBuy || {};
    const deps = ab.enabled ? buildDeps(apiKey) : null;
    const lps = Number(cfg.listPageSize);
    const pageSize = Number.isFinite(lps) && lps >= 1 && lps <= 50 ? Math.floor(lps) : DEFAULT_PAGE_SIZE;
    const roundId = Date.now();
    const logRow = { ts: roundId, roundId, rarity: 'RECENT', collected: 0, matched: 0, boughtOk: 0, boughtFail: 0, fresh: 0 };

    let resp;
    try {
      resp = await fetchRecentList(1, pageSize, apiKey);
    } catch (e) {
      console.warn('[round] recent collect failed: ' + (e && e.message));
      if (e && e.message === 'API_KEY_INVALID') {
        push.notify('apiKeyInvalid', {}).catch(() => {});
        return false;   // key 坏：本轮不计，调度器停
      }
      return true;      // 网络/超时：本轮放弃，下轮再来
    }
    if (!(resp && resp.code === '0' && resp.data && Array.isArray(resp.data.data))) {
      console.warn('[round] recent bad response: ' + (resp && resp.code) + ' ' + (resp && resp.msg || ''));
      return true;
    }

    // —— 判定（纯内存，微秒级）——
    const all = resp.data.data;
    const visible = all.filter((it) => it.side === 'sell' && it.status === 'open');
    const targets = deps ? checkRecent(st, visible) : [];
    logRow.collected = visible.length;
    logRow.matched = targets.length;

    // —— 购买（命中后第一时间出手；逐张串行，写操作恒单链）——
    // 抢不到的撤单在后台跑（buyCard 内 fire-and-forget），买下一张不等它。
    let ok = 0, missed = 0, errored = 0, spent = 0;
    const failReasons = {};   // 接口/网络类失败的原因分布（日志用：与「抢不到」区分开）
    for (const tgt of targets) {
      const r = await buyOne(deps, tgt, st);
      if (r.code === 'ok') { ok++; spent += r.spent; }
      else if (r.code === 'fail') {
        if (r.reason === 'unfilled') { missed++; }   // 抢不到（卖单已被别人买走）
        else { errored++; const k = r.reason || 'buy_failed'; failReasons[k] = (failReasons[k] || 0) + 1; }
      }
      else {   // stop：到暂停阈值（已通知+停调度）/无预算/不够买/auth 坏——放弃本轮剩余候选
        console.warn('[round] buy stopped: ' + (r.reason || ''));
        break;
      }
    }
    logRow.boughtOk = ok; logRow.boughtFail = missed + errored;

    // —— 落账（全部在购买之后，不挡出手）——
    const cursor = Number(st.recentCursor) || 0;
    const maxId = visible.reduce((m, it) => Math.max(m, Number(it.id) || 0), cursor);
    logRow.fresh = visible.filter((it) => Number(it.id) > cursor).length;   // 本页新增数（仅日志统计）
    if (maxId > cursor) st.recentCursor = maxId;
    st.recentList = { items: visible, time: Date.now() };
    st.lastRoundAt = Date.now();
    if (ok) st.autoBuyStatus = null;
    // 一次 set 写完本轮所有 runtime 落账（单事务）
    store.set({
      recentCursor: st.recentCursor, recentList: st.recentList, lastRoundAt: st.lastRoundAt,
      ...(ok ? { autoBuyStatus: null } : {}),
    }).catch((e) => console.warn('[round] state write failed: ' + (e && e.message)));
    await writeRoundLog(logRow);
    if (ok || missed || errored) {
      // 失败拆开打：missed=抢不到（竞争问题）、errored=接口/网络错（系统问题）——排查时一眼区分
      const errs = Object.keys(failReasons).map((k) => k + '×' + failReasons[k]).join(',');
      console.log('[round] recent: ' + visible.length + ' visible / ' + logRow.fresh + ' fresh / matched ' + targets.length
        + ' → bought ' + ok + ', missed ' + missed + ', errored ' + errored + (errs ? '(' + errs + ')' : '') + ', spent ' + spent);
    }
    return true;
  } finally {
    running = false;
    store.set({ isRoundRunning: false }).catch(() => {});   // 幂等清（不 await，不拖慢收轮）
    store.pruneRoundLogs().catch((e) => console.warn('[round] prune logs failed: ' + (e && e.message)));
  }
}

// 自递归调度（gen 代际防双链）：固定节拍——下一轮的起点对齐「本轮起点 + 间隔」，而非「本轮结束 + 间隔」。
// 这样轮自身耗时（RTT + 购买）被间隔吸收：设 0.6s 就是约每 0.6s 一次请求。
// 若本轮耗时已超过间隔（买得多/网络慢），则不等待立即排下一轮（不补跑错过的轮次，只保证不重叠）。
// stop/start 都会 scheduleGen++：旧链在入口或挂起恢复处发现代际过期即自灭。
async function runRoundAndSchedule(gen) {
  if (roundTimer === null || gen !== scheduleGen) return;   // 入口即查（泄漏 timer fire 到此即死，不跑轮）
  const t0 = Date.now();
  let badKey = false;
  try {
    badKey = (await runRound()) === false;
  } catch (e) {
    console.error('[round] error', e);
  }
  if (roundTimer === null || gen !== scheduleGen) return;   // 挂起期间被新链取代 → 自灭，不再排 timer
  if (badKey) { stop(); return; }                           // key 失效：停调度（已推送通知，用户修好 key 后手动启动）
  let secs = 60;
  try { secs = resolveInterval((await store.getAll()).config || {}); } catch (e) {}
  // 随机抖动 ±15%（每轮独立）：实际节拍 = secs × U[1-JITTER, 1+JITTER]
  const beat = secs * (1 - JITTER + Math.random() * 2 * JITTER);
  const waitMs = Math.max(0, beat * 1000 - (Date.now() - t0));   // 扣掉本轮耗时 → 固定节拍
  roundTimer = setTimeout(() => runRoundAndSchedule(gen), waitMs);
  console.log('[scheduler] round took ' + (Date.now() - t0) + 'ms, next in ' + waitMs.toFixed(0) + 'ms (beat ' + beat.toFixed(2) + 's, base ' + secs + 's)');
}

function start() {
  if (roundTimer !== null) return;   // 幂等：已启动不重复
  scheduleGen++;                     // 新链代际（旧链若仍挂起，醒来时过期自灭）
  roundTimer = 'running';
  store.set({ schedulerRunning: true }).catch(() => {});   // 持久化启停状态（重启按此恢复）
  runRoundAndSchedule(scheduleGen);  // 立即首轮，结束后自调度下次
}
function stop() {
  scheduleGen++;                     // 旧链全部过期（泄漏 timer fire 时入口即死）
  if (roundTimer && typeof roundTimer === 'object') clearTimeout(roundTimer);
  roundTimer = null;
  store.set({ schedulerRunning: false }).catch(() => {});   // 持久化（重启后保持停止）
}
function isRunning() { return roundTimer !== null; }

module.exports = { runRound, start, stop, isRunning, buildDeps };
