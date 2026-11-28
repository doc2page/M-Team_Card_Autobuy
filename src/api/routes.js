// Fastify 路由：state/config/trades/scheduler start|stop/key/round-run
const store = require('../store/db');
const scheduler = require('../scheduler/round');
const { verifyApiKey, invalidateApiCfg } = require('../core/mtfetch');
const { fetchProfile } = require('../core/profile');
const { setLang } = require('../core/i18n');
const { sendDiscord } = require('../push/discord');
const { sendNtfy } = require('../push/ntfy');
const { sendTelegram } = require('../push/telegram');

async function routes(fastify) {
  // 运行态
  fastify.get('/api/state', async () => {
    const st = await store.getAll();
    return {
      running: !!st.isRoundRunning,
      schedulerRunning: scheduler.isRunning(),
      autoBuyStatus: st.autoBuyStatus || null,
      lastRoundAt: st.lastRoundAt || 0,
      budget: (st.config && st.config.budget) || null,
      bonus: (st.profile && st.profile.bonus) || null,
      autoBuyThisRound: st.autoBuyThisRound || 0,
      hasKey: !!(await store.getApiKey()),
      autoBuyEnabled: !!(st.config && st.config.autoBuy && st.config.autoBuy.enabled),
    };
  });

  // 配置读（不回显 notify token）
  fastify.get('/api/config', async () => {
    const st = await store.getAll();
    const cfg = Object.assign({}, st.config || {});
    delete cfg.notify;
    return cfg;
  });

  // notify 读（独立接口，掩码 token：只回布尔 has* + 非敏感字段）
  fastify.get('/api/notify', async () => {
    const st = await store.getAll();
    const n = (st.config && st.config.notify) || {};
    const ntfy = n.ntfy || {}, tg = n.telegram || {};
    return {
      enabled: !!n.enabled,
      discordEnabled: !!n.discordEnabled,
      discordProxy: n.discordProxy || '',
      hasDiscordWebhook: !!n.discordWebhookUrl,
      ntfy: { enabled: !!ntfy.enabled, server: ntfy.server || '', topic: ntfy.topic || '', hasToken: !!ntfy.token },
      telegram: { enabled: !!tg.enabled, chatId: tg.chatId || '', proxy: tg.proxy || '', hasBotToken: !!tg.botToken },
    };
  });

  // 通道测试（不要求先保存：前端传当前 cfg，后端字段级合并 saved 兜底，单通道直发）
  fastify.post('/api/notify/test', async (req) => {
    const body = req.body || {};
    const channel = body.channel;
    const cfg = body.cfg || {};
    const st = await store.getAll();
    const saved = (st.config && st.config.notify) || {};
    const savedNtfy = saved.ntfy || {}, savedTg = saved.telegram || {};
    const testInfo = { kind: 'test', name: '测试', price: 0, url: '', poster: '', rarity: '', title: '' };
    try {
      if (channel === 'discord') {
        const merged = {
          discordWebhookUrl: cfg.discordWebhookUrl || saved.discordWebhookUrl || '',
          discordProxy: cfg.discordProxy != null ? cfg.discordProxy : (saved.discordProxy || ''),
        };
        if (!merged.discordWebhookUrl) return { ok: false, reason: 'missing' };
        await sendDiscord(testInfo, merged);
      } else if (channel === 'ntfy') {
        const merged = {
          server: cfg.server != null ? cfg.server : (savedNtfy.server || ''),
          topic: cfg.topic != null ? cfg.topic : (savedNtfy.topic || ''),
          token: cfg.token || savedNtfy.token || '',
        };
        if (!merged.server || !merged.topic) return { ok: false, reason: 'missing' };
        await sendNtfy(testInfo, merged);
      } else if (channel === 'telegram') {
        const merged = {
          botToken: cfg.botToken || savedTg.botToken || '',
          chatId: cfg.chatId != null ? cfg.chatId : (savedTg.chatId || ''),
          proxy: cfg.proxy != null ? cfg.proxy : (savedTg.proxy || ''),
        };
        if (!merged.botToken || !merged.chatId) return { ok: false, reason: 'missing' };
        await sendTelegram(testInfo, merged);
      } else {
        return { ok: false, reason: 'bad_channel' };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: 'send_failed', error: (e && e.message) || String(e) };
    }
  });

  // 配置写（间隔变化重启调度）
  fastify.put('/api/config', async (req) => {
    // intervalSeconds 校验（秒，0.1..86400）：非法直接拒绝（不重启不保存）
    if (req.body && 'intervalSeconds' in req.body) {
      const iv = Number(req.body.intervalSeconds);
      if (!Number.isFinite(iv) || iv < 0.1 || iv > 86400) {
        return { ok: false, reason: 'invalid_interval' };
      }
    }
    // intervalMinutes（分钟，1..1440，仅在没有 intervalSeconds 时生效）：非法同样拒绝
    if (req.body && 'intervalMinutes' in req.body) {
      const ivm = Number(req.body.intervalMinutes);
      if (!Number.isFinite(ivm) || ivm < 1 || ivm > 1440) {
        return { ok: false, reason: 'invalid_interval' };
      }
    }
    // 每页条数（整数 1..50；挂单流单页窗口，调大降漏单概率）
    if (req.body && 'listPageSize' in req.body) {
      const lp = Number(req.body.listPageSize);
      if (!Number.isInteger(lp) || lp < 1 || lp > 50) {
        return { ok: false, reason: 'invalid_page_size' };
      }
    }
    // apiBase 校验（空=默认 .cc；非空须 https:// 开头），去尾斜杠防拼接双斜杠
    if (req.body && 'apiBase' in req.body) {
      const b = String(req.body.apiBase == null ? '' : req.body.apiBase).trim().replace(/\/+$/, '');
      if (b && !/^https:\/\/\S+$/.test(b)) {
        return { ok: false, reason: 'invalid_api_base' };
      }
      req.body.apiBase = b;
    }
    // apiProxy 校验（空=直连；非空须 http(s):// 开头——undici ProxyAgent 仅支持 HTTP 代理端口）
    if (req.body && 'apiProxy' in req.body) {
      const p = String(req.body.apiProxy == null ? '' : req.body.apiProxy).trim().replace(/\/+$/, '');
      if (p && !/^https?:\/\/\S+$/.test(p)) {
        return { ok: false, reason: 'invalid_api_proxy' };
      }
      req.body.apiProxy = p;
    }
    const st = await store.getAll();
    const old = st.config || {};
    // budget.spent 保护：客户端不得重置已花费（防绕预算）
    if (req.body && req.body.budget) {
      req.body.budget = Object.assign({}, old.budget || {}, req.body.budget, { spent: Number((old.budget && old.budget.spent) || 0) });
    }
    // notify 深合并保护（PUT 不要求传完整 notify，部分更新；token 空保留旧，子对象不整体替换）
    let notify;
    if (req.body && req.body.notify) {
      const oldN = old.notify || {};
      const newN = req.body.notify || {};
      const oldNtfy = oldN.ntfy || {}, newNtfy = newN.ntfy || {};
      const oldTg = oldN.telegram || {}, newTg = newN.telegram || {};
      notify = {
        enabled: newN.enabled != null ? !!newN.enabled : !!oldN.enabled,
        discordEnabled: newN.discordEnabled != null ? !!newN.discordEnabled : !!oldN.discordEnabled,
        discordWebhookUrl: newN.discordWebhookUrl ? String(newN.discordWebhookUrl) : (oldN.discordWebhookUrl || ''),
        discordProxy: newN.discordProxy != null ? String(newN.discordProxy) : (oldN.discordProxy || ''),
        ntfy: {
          enabled: newNtfy.enabled != null ? !!newNtfy.enabled : !!oldNtfy.enabled,
          server: newNtfy.server != null ? String(newNtfy.server) : (oldNtfy.server || ''),
          topic: newNtfy.topic != null ? String(newNtfy.topic) : (oldNtfy.topic || ''),
          token: newNtfy.token ? String(newNtfy.token) : (oldNtfy.token || ''),
        },
        telegram: {
          enabled: newTg.enabled != null ? !!newTg.enabled : !!oldTg.enabled,
          botToken: newTg.botToken ? String(newTg.botToken) : (oldTg.botToken || ''),
          chatId: newTg.chatId != null ? String(newTg.chatId) : (oldTg.chatId || ''),
          proxy: newTg.proxy != null ? String(newTg.proxy) : (oldTg.proxy || ''),
        },
      };
    } else {
      notify = old.notify;
    }
    const newCfg = Object.assign({}, old, req.body || {}, { notify });
    await store.set({ config: newCfg });
    invalidateApiCfg();   // base/proxy 可能变了 → mtfetch 缓存失效，下一请求重新解析
    if (req.body && ('intervalSeconds' in req.body || 'intervalMinutes' in req.body)) {
      // 仅 scheduler 运行中才重启调度以应用新间隔；停止态保存配置不应触发启动
      if (scheduler.isRunning()) {
        scheduler.stop();
        scheduler.start();
      }
    }
    // 切语言即时生效（避免推送文案用旧语言直到重启）
    if (req.body && req.body.lang) setLang(req.body.lang);
    return { ok: true };
  });

  // 重置可用预算：把 budget.spent 清零（保留 total/pauseThreshold）。独立于 PUT config（后者强制保护 spent，无法重置）
  fastify.post('/api/budget/reset', async () => {
    await store.resetBudgetSpent();
    return { ok: true };
  });

  // 成交历史
  fastify.get('/api/trades', async (req) => {
    const n = Number(req.query.limit);
    const limit = Number.isFinite(n) && n > 0 ? Math.min(n, 500) : 50;
    return { trades: await store.getTrades(limit) };
  });

  // 采集数据：最近一轮拉到的有效卖单（每轮整页替换），按价格升序；机制卡的 rarity 标为 MECH。
  fastify.get('/api/listings', async () => {
    const st = await store.getAll();
    const rl = st.recentList || {};
    const rows = (rl.items || []).map((it) => ({
      filmName: it.filmName || '',
      rarity: it.provenance === 'mech' ? 'MECH' : (it.rarity || ''),
      lowestAsk: Number(it.price), provenance: it.provenance || '', time: rl.time || 0,
    }));
    rows.sort((a, b) => (Number(a.lowestAsk) || 0) - (Number(b.lowestAsk) || 0));
    return { rows, count: rows.length, lastCollect: rl.time || st.lastRoundAt || 0 };
  });

  // 每轮采集/购买日志（从新到旧；limit 默认 100 上限 500，offset 分页）
  fastify.get('/api/logs', async (req) => {
    const q = req.query || {};
    const r = await store.getRoundLogs(q.limit, q.offset);
    return { total: r.total, logs: r.rows };
  });

  // 账户资料（web 页面加载时刷新 bonus 显示；轮次内不拉）
  fastify.get('/api/profile', async () => {
    const apiKey = await store.getApiKey();
    if (!apiKey) return { ok: false, reason: 'no_key' };
    try {
      await fetchProfile(apiKey, store);
      const p = await store.getProfile();
      return { ok: true, bonus: (p && p.bonus) || 0 };
    } catch (e) {
      return { ok: false, reason: 'network' };
    }
  });

  // 启动 / 停止 scheduler
  fastify.post('/api/scheduler/start', async () => {
    const st = await store.getAll();
    const bTotal = Number(st.config && st.config.budget && st.config.budget.total) || 0;
    if (bTotal <= 0) return { ok: false, reason: 'no_budget' };   // 不设预算不允许启动
    scheduler.start();
    return { ok: true };
  });
  fastify.post('/api/scheduler/stop', async () => {
    scheduler.stop();
    await store.set({ autoBuyStatus: null, isRoundRunning: false });   // 清残留文案 + 本轮标志
    return { ok: true };
  });

  // 验证并保存 key
  fastify.post('/api/key', async (req) => {
    const raw = req.body && req.body.key;
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!key) return { ok: false, reason: 'empty' };
    let ok;
    try { ok = await verifyApiKey(key); } catch (e) { return { ok: false, reason: 'network' }; }
    if (!ok) return { ok: false, reason: 'invalid' };
    await store.setApiKey(key);
    return { ok: true };
  });

  // 手动触发一轮（调试用；异步触发不等待，避免长请求）
  fastify.post('/api/round/run', async () => {
    scheduler.runRound().catch((e) => console.error('[api] runRound error', e));
    return { ok: true };
  });
}

module.exports = { routes };
