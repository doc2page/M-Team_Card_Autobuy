const Database = require('better-sqlite3');
const path = require('node:path');
const fs = require('node:fs');

const DB_PATH = process.env.MTC_AUTOBUY_DB || path.join(__dirname, '..', '..', 'data', 'autobuy.db');
let db = null;

function getDb() {
  if (!db) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runtime (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trades (
        id TEXT PRIMARY KEY, filmId TEXT, filmName TEXT, rarity TEXT, provenance TEXT,
        title TEXT, price REAL, fee REAL, buyerId TEXT, sellerId TEXT,
        tradedAt TEXT, poster TEXT, created_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS cancel_failed_orders (
        orderId INTEGER PRIMARY KEY, filmId TEXT, rarity TEXT, provenance TEXT,
        price REAL, url TEXT, ts INTEGER
      );
      CREATE TABLE IF NOT EXISTS round_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, round_id INTEGER, rarity TEXT,
        collected INTEGER DEFAULT 0, matched INTEGER DEFAULT 0,
        bought_ok INTEGER DEFAULT 0, bought_fail INTEGER DEFAULT 0,
        fresh INTEGER DEFAULT 0
      );
    `);
  }
  return db;
}

// runtime 字段集合：这些键存进 runtime 表的同一个 JSON（逐键合并，写一个不覆盖其它）。
// cancelFailedOrders 走专用表（addCancelFailed 写入），不进此集合。
const RUNTIME_KEYS = new Set(['round', 'autoBuyStatus', 'autoBuyHistory',
  'autoBuyThisRound', 'isRoundRunning', 'running', 'paused', 'lastRoundAt', 'stats', 'history', 'schedulerRunning',
  'recentCursor',   // 已见过的最大挂单 id（仅日志「+N」统计用）
  'recentList']);   // 最近一轮拉到的有效卖单快照（GET /api/listings 读）

function readJson(table) {
  const row = getDb().prepare(`SELECT value FROM ${table} WHERE key=?`).get('app');
  if (!row) return {};
  try { return JSON.parse(row.value); } catch (e) { return {}; }
}
function writeJson(table, obj) {
  const d = getDb();
  d.prepare(`INSERT INTO ${table}(key,value) VALUES('app',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
    .run(JSON.stringify(obj));
}

async function getAll() {
  const config = readJson('config');
  const runtime = readJson('runtime');
  const profile = readJson('profile');
  const d = getDb();
  const keyRow = d.prepare("SELECT value FROM secrets WHERE key='mtApiKey'").get();
  const cf = d.prepare('SELECT orderId, filmId, rarity, provenance, price, url, ts FROM cancel_failed_orders ORDER BY ts DESC').all();
  return Object.assign({ config, profile, mtApiKey: keyRow ? keyRow.value : '', cancelFailedOrders: cf }, runtime);
}

async function set(partial) {
  const d = getDb();
  d.transaction(() => {
    for (const [k, v] of Object.entries(partial)) {
      if (k === 'config') writeJson('config', v);
      else if (k === 'profile') writeJson('profile', v);
      else if (k === 'mtApiKey') d.prepare("INSERT INTO secrets(key,value) VALUES('mtApiKey',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(v));
      else if (k === 'cancelFailedOrders') {
        // 全量替换专用表
        d.prepare('DELETE FROM cancel_failed_orders').run();
        const ins = d.prepare('INSERT OR REPLACE INTO cancel_failed_orders(orderId,filmId,rarity,provenance,price,url,ts) VALUES(@orderId,@filmId,@rarity,@provenance,@price,@url,@ts)');
        for (const rec of (Array.isArray(v) ? v : [])) {
          ins.run({ orderId: Number(rec.orderId), filmId: rec.filmId || '', rarity: rec.rarity || '', provenance: rec.provenance || '', price: Number(rec.price) || 0, url: rec.url || '', ts: rec.ts || Date.now() });
        }
      }
      else if (RUNTIME_KEYS.has(k)) {
        const rt = readJson('runtime');
        rt[k] = v;
        writeJson('runtime', rt);
      }
    }
  })();
}

async function getApiKey() { const d = getDb(); const r = d.prepare("SELECT value FROM secrets WHERE key='mtApiKey'").get(); return r ? r.value : ''; }
// 同步读 config（mtfetch 缓存失效后重新解析 base/proxy 用；单行读，轻量）
function getConfigSync() { return readJson('config'); }
async function setApiKey(k) { return set({ mtApiKey: k }); }
async function getProfile() { return readJson('profile'); }
async function setProfile(p) { return set({ profile: p }); }

async function addTrade(trade) {
  const d = getDb();
  d.prepare(`INSERT OR REPLACE INTO trades(id,filmId,filmName,rarity,provenance,title,price,fee,buyerId,sellerId,tradedAt,poster,created_at)
    VALUES(@id,@filmId,@filmName,@rarity,@provenance,@title,@price,@fee,@buyerId,@sellerId,@tradedAt,@poster,@created_at)`)
    .run({
      id: String(trade.id), filmId: trade.filmId || '', filmName: trade.filmName || '',
      rarity: trade.rarity || '', provenance: trade.provenance || '', title: trade.title || '',
      price: Number(trade.price) || 0, fee: Number(trade.fee) || 0,
      buyerId: trade.buyerId || '', sellerId: trade.sellerId || '',
      tradedAt: trade.tradedAt || '', poster: trade.poster || '',
      created_at: trade.created_at || Date.now(),
    });
}
async function getTrades(limit) {
  const d = getDb();
  return d.prepare('SELECT id,filmId,filmName,rarity,provenance,title,price,fee,buyerId,sellerId,tradedAt,poster FROM trades ORDER BY tradedAt DESC LIMIT ?').all(Math.max(1, limit || 50));
}
async function addCancelFailed(rec) {
  if (!rec || rec.orderId == null) return;
  const d = getDb();
  d.prepare(`INSERT OR REPLACE INTO cancel_failed_orders(orderId,filmId,rarity,provenance,price,url,ts) VALUES(@orderId,@filmId,@rarity,@provenance,@price,@url,@ts)`)
    .run({ orderId: Number(rec.orderId), filmId: rec.filmId || '', rarity: rec.rarity || '', provenance: rec.provenance || '', price: Number(rec.price) || 0, url: rec.url || '', ts: rec.ts || Date.now() });
}

// ---------- 每轮采集/购买日志 ----------
// 单条 = 一轮「拉取 + 判定 + 购买」的统计，轮末一次写入。写失败由调用方 try/catch 隔离（不影响购买主链路）。
async function addRoundLog(row) {
  const d = getDb();
  const info = d.prepare(`INSERT INTO round_logs(ts,round_id,rarity,collected,matched,bought_ok,bought_fail,fresh)
    VALUES(@ts,@round_id,@rarity,@collected,@matched,@bought_ok,@bought_fail,@fresh)`)
    .run({
      ts: Number(row.ts) || Date.now(), round_id: Number(row.roundId) || 0, rarity: String(row.rarity || ''),
      collected: Number(row.collected) || 0, matched: Number(row.matched) || 0,
      bought_ok: Number(row.boughtOk) || 0, bought_fail: Number(row.boughtFail) || 0,
      fresh: Number(row.fresh) || 0,
    });
  return info.lastInsertRowid;
}
async function getRoundLogs(limit, offset) {
  const d = getDb();
  const total = d.prepare('SELECT COUNT(*) AS n FROM round_logs').get().n;
  const rows = d.prepare('SELECT id,ts,round_id,rarity,collected,matched,bought_ok,bought_fail,fresh FROM round_logs ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(Math.max(1, Math.min(500, Number(limit) || 100)), Math.max(0, Number(offset) || 0));
  return { total, rows };
}
// 清理（fire-and-forget 调用）：有购买记录（成功或失败）全保留；无购买记录仅留最新 20 条。
// async 使调用方可 .catch（fire-and-forget 不阻塞轮次）。
async function pruneRoundLogs() {
  getDb().prepare(`DELETE FROM round_logs WHERE bought_ok=0 AND bought_fail=0
    AND id NOT IN (SELECT id FROM round_logs WHERE bought_ok=0 AND bought_fail=0 ORDER BY id DESC LIMIT 20)`).run();
}

// 预算扣减原子方法：事务内读 config.budget → spent+=price → 写回。
// 防并发的读-改-写互相覆盖而丢失扣减。
// 保留 total/pauseThreshold 不变（只改 spent）。
// row 缺失或 JSON 损坏时 no-op（不写回）——否则 cfg={} 仍写回会清掉 autoBuy/notify/lang 等所有配置。
function addBudgetSpent(price) {
  const d = getDb();
  d.transaction(() => {
    const row = d.prepare("SELECT value FROM config WHERE key='app'").get();
    if (!row) return;                          // 无 config，no-op
    let cfg;
    try { cfg = JSON.parse(row.value); } catch (e) { return; }   // 损坏，no-op（不清）
    const b = cfg.budget || {};
    b.spent = (Number(b.spent) || 0) + (Number(price) || 0);
    cfg.budget = b;
    d.prepare("INSERT INTO config(key,value) VALUES('app',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify(cfg));
  })();
}

// 预算重置：事务内把 budget.spent 清零（保留 total/pauseThreshold）——即「重置可用预算」。
// 模式同 addBudgetSpent；row 缺失/JSON 损坏时 no-op（不清空 config）。
function resetBudgetSpent() {
  const d = getDb();
  d.transaction(() => {
    const row = d.prepare("SELECT value FROM config WHERE key='app'").get();
    if (!row) return;
    let cfg;
    try { cfg = JSON.parse(row.value); } catch (e) { return; }
    const b = cfg.budget || {};
    b.spent = 0;
    cfg.budget = b;
    d.prepare("INSERT INTO config(key,value) VALUES('app',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify(cfg));
  })();
}

module.exports = { getDb, getAll, set, getApiKey, setApiKey, getConfigSync, getProfile, setProfile, addTrade, getTrades, addCancelFailed, addRoundLog, getRoundLogs, pruneRoundLogs, addBudgetSpent, resetBudgetSpent };
