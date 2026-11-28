// 极简实时前端：3s 轮询 /api/state + /api/trades，新成交顶部高亮，配置面板交互
const RARITIES = ['UR', 'SSR', 'SR', 'R', 'N'];
const MECH_TYPES = [{ type: 'mana_voucher', label: '魔力符券' }, { type: 'single_free', label: '置顶免费符' }, { type: 'vip_7d', label: 'VIP七日符' }];
let lastTopTradeId = null;
let lastState = {};

// ---- i18n（页内切换：localStorage 持久化 + t()/applyI18n() + setLang 重渲染）----
let lang = localStorage.getItem('mtca.lang') || ((navigator.language || 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh');
function t(key) {
  const msg = (window.MSG && (window.MSG[lang] || window.MSG.zh)) || {};
  return msg[key] != null ? msg[key] : key;
}
function applyI18n() {
  const msg = (window.MSG && (window.MSG[lang] || window.MSG.zh)) || {};
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.getAttribute('data-i18n');
    if (msg[k] != null) el.textContent = msg[k];
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    const k = el.getAttribute('data-i18n-ph');
    if (msg[k] != null) el.placeholder = msg[k];
  });
  document.documentElement.lang = lang;
  const lb = document.getElementById('btn-lang');
  if (lb) lb.textContent = lang === 'zh' ? '中' : 'EN';
}
function setLang(l) {
  lang = l;
  localStorage.setItem('mtca.lang', l);
  applyI18n();
  renderState(lastState || {});
  // 刷新动态 placeholder（已设置/未设置态随语言切换）
  loadNotify();
}

// ---- 主题（深色/浅色，localStorage 持久化，不跟随系统）----
let theme = localStorage.getItem('mtca.theme') || 'dark';
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  const btn = document.getElementById('btn-theme');
  if (btn) { btn.textContent = theme === 'dark' ? '🌙' : '☀️'; btn.title = theme === 'dark' ? '切换到浅色' : '切换到深色'; }
}
function setTheme(t) { theme = t; localStorage.setItem('mtca.theme', t); applyTheme(); }

// ---- 轮询 ----
async function poll() {
  try {
    const [stateRes, tradesRes, collectsRes] = await Promise.all([
      fetch('/api/state').then((r) => r.json()),
      fetch('/api/trades?limit=50').then((r) => r.json()),
      fetch('/api/listings').then((r) => r.json()),
    ]);
    renderState(stateRes);
    renderCollects(collectsRes.rows || []);
    const ct = document.getElementById('collects-time');
    if (ct) ct.textContent = collectsRes.lastCollect ? new Date(collectsRes.lastCollect).toLocaleTimeString() : '';
    renderTrades(tradesRes.trades || []);
  } catch (e) { console.warn('poll failed', e); }
}

function el(tag, opts) {
  const n = document.createElement(tag);
  if (opts) {
    if (opts.cls) n.className = opts.cls;
    if (opts.text != null) n.textContent = opts.text;
    if (opts.attrs) for (const k in opts.attrs) n.setAttribute(k, opts.attrs[k]);
  }
  return n;
}

function renderState(s) {
  lastState = s || {};
  const badge = document.getElementById('status-badge');
  const schedOn = !!s.schedulerRunning;
  let cls, txt;
  if (!s.hasKey) { cls = 'idle'; txt = t('badgeNoKey'); }           // 无 key 优先
  else if (!schedOn) { cls = 'paused'; txt = t('stopped'); }        // scheduler 已停止（用 paused 配色）
  else if (s.running) { cls = 'running'; txt = t('badgeRunning'); } // 本轮采集中
  else { cls = 'running'; txt = t('waiting'); }                     // 运行中（等待下一轮）
  badge.className = 'badge ' + cls;
  badge.textContent = txt;
  // 启停按钮：根据 schedulerRunning 切换文字 + dataset；停态无预算 disabled
  const btn = document.getElementById('btn-scheduler');
  if (btn) {
    const total = (s.budget && s.budget.total) || 0;
    if (schedOn) {
      btn.textContent = t('btnStop');
      btn.dataset.running = '1';
      btn.disabled = false;
    } else {
      btn.textContent = t('btnStart');
      btn.dataset.running = '0';
      btn.disabled = total <= 0;   // 无预算不允许启动
    }
  }
  const total = (s.budget && s.budget.total) || 0;
  const spent = (s.budget && s.budget.spent) || 0;
  const usable = total - spent;   // 纯预算剩余（与 server 的 computeUsable 一致）
  const last = s.lastRoundAt ? new Date(s.lastRoundAt).toLocaleTimeString() : '—';
  const sep = '　';
  const detail = document.getElementById('state-detail');
  detail.replaceChildren(
    el('div', { text: t('lblKey') + '：' + (s.hasKey ? t('keyConfigured') : t('keyNotConfigured')) + sep + t('autoBuyLabel') + '：' + (s.autoBuyEnabled ? t('autoBuyOn') : t('autoBuyOff')) }),
    el('div', { text: t('current') + '：' + (s.autoBuyStatus || '—') }),
    el('div', { text: t('budgetUsable') + '：' + usable + '（' + t('totalLabel') + ' ' + total + '，' + t('magicLabel') + ' ' + (s.bonus || 0) + '）' }),
    el('div', { text: t('roundBought') + '：' + (s.autoBuyThisRound || 0) + sep + t('lastCollect') + '：' + last }),
  );
  // 运行时锁：schedulerRunning 时配置面板不允许修改（input/button disabled + chips 经 CSS pointer-events 挡）
  const cfgPanel = document.getElementById('config-panel');
  if (cfgPanel) {
    cfgPanel.classList.toggle('locked', schedOn);
    cfgPanel.querySelectorAll('input, button:not(.tab-btn)').forEach((el) => { el.disabled = schedOn; });
  }
}

function renderCollects(rows) {
  const tbody = document.querySelector('#collects-table tbody');
  const frag = document.createDocumentFragment();
  rows.forEach((r) => {
    const tr = el('tr');
    tr.appendChild(el('td', { text: r.filmName || '' }));
    const rc = el('td');
    rc.appendChild(el('span', { cls: 'rarity-tag r-' + (r.rarity || ''), text: r.rarity || '' }));
    tr.appendChild(rc);
    tr.appendChild(el('td', { text: String(r.lowestAsk != null ? r.lowestAsk : '') }));
    frag.appendChild(tr);
  });
  tbody.replaceChildren(frag);
}

function renderTrades(trades) {
  const tbody = document.querySelector('#trades-table tbody');
  const topId = trades[0] && trades[0].id;
  const isNew = topId && topId !== lastTopTradeId && lastTopTradeId !== null;
  const frag = document.createDocumentFragment();
  trades.forEach((t) => {
    const tr = el('tr', { cls: isNew && t.id === topId ? 'new' : '' });
    tr.appendChild(el('td', { text: t.filmName || '' }));
    const rarityCell = el('td');
    rarityCell.appendChild(el('span', { cls: 'rarity-tag r-' + (t.rarity || ''), text: t.rarity || '' }));
    tr.appendChild(rarityCell);
    tr.appendChild(el('td', { text: String(t.price || 0) }));
    tr.appendChild(el('td', { text: t.tradedAt || '' }));
    frag.appendChild(tr);
  });
  tbody.replaceChildren(frag);
  lastTopTradeId = topId;
}

// ---- 配置 ----
async function loadConfig() {
  try {
    const cfg = await fetch('/api/config').then((r) => r.json());
    document.getElementById('cfg-interval').value = cfg.intervalSeconds != null ? cfg.intervalSeconds : (cfg.intervalMinutes ? cfg.intervalMinutes * 60 : 60);
    document.getElementById('cfg-api-base').value = cfg.apiBase || '';
    document.getElementById('cfg-api-proxy').value = cfg.apiProxy || '';
    document.getElementById('cfg-page-size').value = cfg.listPageSize != null ? cfg.listPageSize : 3;
    document.getElementById('cfg-budget').value = (cfg.budget && cfg.budget.total) || 0;
    document.getElementById('cfg-pause').value = (cfg.budget && cfg.budget.pauseThreshold) || 2000;
    document.getElementById('cfg-autobuy-enabled').checked = !!(cfg.autoBuy && cfg.autoBuy.enabled);
    renderRarityChips(cfg.autoBuy || {});
    renderMechChips(cfg.autoBuy || {});
  } catch (e) { console.warn('loadConfig failed', e); }
  loadNotify();
}

async function loadNotify() {
  try {
    const n = await fetch('/api/notify').then((r) => r.json());
    document.getElementById('cfg-notify-enabled').checked = !!n.enabled;
    document.getElementById('cfg-discord-enabled').checked = !!n.discordEnabled;
    document.getElementById('cfg-discord-proxy').value = n.discordProxy || '';
    document.getElementById('cfg-discord-webhook').value = '';
    document.getElementById('cfg-discord-webhook').placeholder = n.hasDiscordWebhook ? t('phTokenSet') : t('phWebhookUrl');
    const ntfy = n.ntfy || {};
    document.getElementById('cfg-ntfy-enabled').checked = !!ntfy.enabled;
    document.getElementById('cfg-ntfy-server').value = ntfy.server || '';
    document.getElementById('cfg-ntfy-topic').value = ntfy.topic || '';
    document.getElementById('cfg-ntfy-token').value = '';
    document.getElementById('cfg-ntfy-token').placeholder = ntfy.hasToken ? t('phTokenSet') : t('phNtfyToken');
    const tg = n.telegram || {};
    document.getElementById('cfg-tg-enabled').checked = !!tg.enabled;
    document.getElementById('cfg-tg-chatid').value = tg.chatId || '';
    document.getElementById('cfg-tg-proxy').value = tg.proxy || '';
    document.getElementById('cfg-tg-token').value = '';
    document.getElementById('cfg-tg-token').placeholder = tg.hasBotToken ? t('phTokenSet') : t('phBotToken');
  } catch (e) { console.warn('loadNotify failed', e); }
}

function renderRarityChips(ab) {
  const box = document.getElementById('cfg-rarities');
  const on = new Set(ab.rarities || []);
  box.replaceChildren();
  RARITIES.forEach((r) => {
    const chip = el('span', { cls: 'chip' + (on.has(r) ? ' on' : ''), text: r, attrs: { 'data-rarity': r } });
    chip.onclick = () => { chip.classList.toggle('on'); syncThresholds(); };
    box.appendChild(chip);
  });
  // 初次渲染阈值区（仅勾选的，带初始值）
  syncThresholds(ab.maxPriceByRarity || {});
}

function syncThresholds(initialLimits) {
  // 重新渲染阈值区（勾选变化时）；initialLimits 仅首次加载用
  const chips = document.querySelectorAll('#cfg-rarities .chip');
  const thBox = document.getElementById('cfg-thresholds');
  const existing = {};
  thBox.querySelectorAll('.thr-input').forEach((i) => { existing[i.dataset.rarity] = i.value; });
  thBox.replaceChildren();
  chips.forEach((c) => {
    if (c.classList.contains('on')) {
      const r = c.dataset.rarity;
      const lbl = el('label');
      lbl.appendChild(el('span', { text: r + ' ' + t('threshold') + ' ' }));
      const inp = el('input', { cls: 'thr-input', attrs: { type: 'number', 'data-rarity': r } });
      const init = existing[r] !== undefined ? existing[r]
        : (initialLimits && initialLimits[r] !== undefined ? initialLimits[r] : 0);
      inp.value = init;
      lbl.appendChild(inp);
      thBox.appendChild(lbl);
    }
  });
}

function renderMechChips(ab) {
  const box = document.getElementById('cfg-mech-chips');
  const on = new Set(ab.mechTypes || []);
  box.replaceChildren();
  MECH_TYPES.forEach((m) => {
    const chip = el('span', { cls: 'chip' + (on.has(m.type) ? ' on' : ''), text: m.label, attrs: { 'data-mech': m.type } });
    chip.onclick = () => { chip.classList.toggle('on'); syncMechThresholds(); };
    box.appendChild(chip);
  });
  syncMechThresholds(ab.maxPriceByMech || {});
}

function syncMechThresholds(initialLimits) {
  const chips = document.querySelectorAll('#cfg-mech-chips .chip');
  const thBox = document.getElementById('cfg-mech-thresholds');
  const existing = {};
  thBox.querySelectorAll('.thr-mech').forEach((i) => { existing[i.dataset.mech] = i.value; });
  thBox.replaceChildren();
  chips.forEach((c) => {
    if (c.classList.contains('on')) {
      const t2 = c.dataset.mech;
      const lbl = el('label');
      lbl.appendChild(el('span', { text: ((MECH_TYPES.find((m) => m.type === t2) || {}).label || t2) + ' ' + t('threshold') + ' ' }));
      const inp = el('input', { cls: 'thr-mech', attrs: { type: 'number', 'data-mech': t2 } });
      const init = existing[t2] !== undefined ? existing[t2]
        : (initialLimits && initialLimits[t2] !== undefined ? initialLimits[t2] : 0);
      inp.value = init;
      lbl.appendChild(inp);
      thBox.appendChild(lbl);
    }
  });
}

document.getElementById('btn-lang').onclick = () => setLang(lang === 'zh' ? 'en' : 'zh');
document.getElementById('btn-theme').onclick = () => setTheme(theme === 'dark' ? 'light' : 'dark');

document.getElementById('btn-save-key').onclick = async () => {
  const key = document.getElementById('cfg-key').value.trim();
  if (!key) { alert(t('missingField')); return; }
  const r = await fetch('/api/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) }).then((x) => x.json());
  alert(r.ok ? t('savedKeyOk') : (t('failPrefix') + '：' + (r.reason || '')));
};
document.getElementById('btn-save-config').onclick = async () => {
  const old = await fetch('/api/config').then((r) => r.json());
  const rarities = Array.from(document.querySelectorAll('#cfg-rarities .chip.on')).map((c) => c.dataset.rarity);
  const maxPriceByRarity = {};
  document.querySelectorAll('#cfg-thresholds .thr-input').forEach((i) => { maxPriceByRarity[i.dataset.rarity] = Number(i.value) || 0; });
  const mechTypes = Array.from(document.querySelectorAll('#cfg-mech-chips .chip.on')).map((c) => c.dataset.mech);
  const maxPriceByMech = {};
  document.querySelectorAll('#cfg-mech-thresholds .thr-mech').forEach((i) => { maxPriceByMech[i.dataset.mech] = Number(i.value) || 0; });
  const saveRes = await fetch('/api/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      intervalSeconds: Number(document.getElementById('cfg-interval').value) || 60,
      listPageSize: Number(document.getElementById('cfg-page-size').value) || 3,
      apiBase: document.getElementById('cfg-api-base').value,
      apiProxy: document.getElementById('cfg-api-proxy').value,
      budget: { total: Number(document.getElementById('cfg-budget').value) || 0, pauseThreshold: Number(document.getElementById('cfg-pause').value) || 2000 },
      autoBuy: Object.assign({}, old.autoBuy || {}, {
        enabled: document.getElementById('cfg-autobuy-enabled').checked,
        rarities: rarities,
        maxPriceByRarity: maxPriceByRarity,
        mechTypes: mechTypes,
        maxPriceByMech: maxPriceByMech,
      }),
      notify: {
        enabled: document.getElementById('cfg-notify-enabled').checked,
        discordEnabled: document.getElementById('cfg-discord-enabled').checked,
        discordWebhookUrl: document.getElementById('cfg-discord-webhook').value,
        discordProxy: document.getElementById('cfg-discord-proxy').value,
        ntfy: {
          enabled: document.getElementById('cfg-ntfy-enabled').checked,
          server: document.getElementById('cfg-ntfy-server').value,
          topic: document.getElementById('cfg-ntfy-topic').value,
          token: document.getElementById('cfg-ntfy-token').value,
        },
        telegram: {
          enabled: document.getElementById('cfg-tg-enabled').checked,
          botToken: document.getElementById('cfg-tg-token').value,
          chatId: document.getElementById('cfg-tg-chatid').value,
          proxy: document.getElementById('cfg-tg-proxy').value,
        },
      },
    }),
  });
  const sr = await saveRes.json();
  if (!sr.ok) { alert(t('failPrefix') + '：' + (sr.reason || '')); return; }   // 保存被拒时如实提示原因
  alert(t('savedOk'));
};
document.getElementById('btn-scheduler').onclick = async () => {
  const running = document.getElementById('btn-scheduler').dataset.running === '1';
  if (running) {
    await fetch('/api/scheduler/stop', { method: 'POST' });
  } else {
    const r = await fetch('/api/scheduler/start', { method: 'POST' }).then((x) => x.json());
    if (!r.ok && r.reason === 'no_budget') { alert(t('noBudget')); return; }
  }
  poll();   // 立即刷新状态
};
// 重置可用预算：spent 清零（独立 API；PUT config 强制保护 spent 无法重置）
document.getElementById('btn-reset-budget').onclick = async () => {
  if (!confirm(t('resetBudgetConfirm'))) return;
  const r = await fetch('/api/budget/reset', { method: 'POST' }).then((x) => x.json());
  alert(r.ok ? t('resetBudgetOk') : (t('failPrefix') + '：' + (r.reason || '')));
  poll();   // 立即刷新可用预算展示
};

// ---- 采集购买日志模态（每轮一行：时间/分类/采集/符合/购买 成功/失败；从新到旧，滚动分批加载） ----
let logOffset = 0, logTotal = 0, logLoading = false, lastRoundId = null;
function fmtLogTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + Math.floor(d.getMilliseconds() / 100);
}
async function loadLogs() {
  if (logLoading || (logOffset >= logTotal && logOffset > 0)) return;
  logLoading = true;
  try {
    const r = await fetch('/api/logs?limit=100&offset=' + logOffset).then((x) => x.json());
    logTotal = r.total || 0;
    const tbody = document.querySelector('#log-table tbody');
    const frag = document.createDocumentFragment();
    (r.logs || []).forEach((row) => {
      const sep = row.round_id !== lastRoundId;   // round_id 变化 = 新一轮 → 分组分隔线
      const tr = el('tr', { cls: sep ? 'round-sep' : '' });
      tr.appendChild(el('td', { cls: 'log-time', text: fmtLogTime(row.ts) }));
      const rc = el('td');
      rc.appendChild(el('span', { cls: 'rarity-tag r-' + (row.rarity === 'MECH' ? 'mech' : row.rarity), text: row.rarity }));
      tr.appendChild(rc);
      tr.appendChild(el('td', { text: row.fresh > 0 ? (row.collected + ' (+' + row.fresh + ')') : String(row.collected) }));
      tr.appendChild(el('td', { text: String(row.matched) }));
      const hasBuy = row.bought_ok || row.bought_fail;
      tr.appendChild(el('td', { cls: hasBuy ? (row.bought_ok ? 'log-bought' : 'log-fail') : '', text: hasBuy ? (row.bought_ok + '/' + row.bought_fail) : '—' }));
      lastRoundId = row.round_id;
      frag.appendChild(tr);
    });
    tbody.appendChild(frag);
    logOffset += (r.logs || []).length;
    const more = document.getElementById('log-more');
    if (more) more.textContent = logTotal === 0 ? t('logEmpty') : (logOffset >= logTotal ? t('logAllLoaded') : t('logLoadMore') + ' · ' + logOffset + '/' + logTotal);
  } catch (e) { console.warn('loadLogs failed', e); }
  logLoading = false;
}
function openLogModal() {
  document.getElementById('log-modal').classList.remove('hidden');
  document.querySelector('#log-table tbody').replaceChildren();
  logOffset = 0; logTotal = 0; lastRoundId = null;
  loadLogs();
}
function closeLogModal() { document.getElementById('log-modal').classList.add('hidden'); }
document.getElementById('btn-logs').onclick = openLogModal;
document.getElementById('log-close').onclick = closeLogModal;
document.getElementById('log-modal').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeLogModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeLogModal(); });
document.getElementById('log-scroll').addEventListener('scroll', function () {
  if (this.scrollTop + this.clientHeight >= this.scrollHeight - 30) loadLogs();   // 滚到底自动加载下一批
});

// ---- 启动 ----
// 通道测试按钮：取当前表单值（token 空则后端用已保存值兜底）
document.querySelectorAll('.btn-test').forEach((btn) => {
  btn.onclick = async () => {
    const channel = btn.dataset.channel;
    let cfg = {};
    if (channel === 'discord') cfg = { discordWebhookUrl: document.getElementById('cfg-discord-webhook').value, discordProxy: document.getElementById('cfg-discord-proxy').value };
    else if (channel === 'ntfy') cfg = { server: document.getElementById('cfg-ntfy-server').value, topic: document.getElementById('cfg-ntfy-topic').value, token: document.getElementById('cfg-ntfy-token').value };
    else if (channel === 'telegram') cfg = { botToken: document.getElementById('cfg-tg-token').value, chatId: document.getElementById('cfg-tg-chatid').value, proxy: document.getElementById('cfg-tg-proxy').value };
    const orig = btn.textContent;
    btn.disabled = true; btn.textContent = t('sending');
    try {
      const r = await fetch('/api/notify/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, cfg }) }).then((x) => x.json());
      alert(r.ok ? t('testSent') : (t('testFail') + '：' + (r.reason || '') + (r.error ? '（' + r.error + '）' : '')));
    } catch (e) { alert(t('reqFail') + '：' + e.message); }
    btn.disabled = false; btn.textContent = orig;
  };
});
// 配置面板 tab 切换
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('on', b === btn));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== btn.dataset.tab));
  };
});
applyI18n();
applyTheme();   // 启动时高亮当前主题按钮
// 页面加载时刷新账户资料（bonus 显示数据源）
fetch('/api/profile').then(() => poll()).catch(() => {});
loadConfig();
poll();
setInterval(poll, 3000);
