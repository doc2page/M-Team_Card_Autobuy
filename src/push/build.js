// 三端推送渲染层：buildDiscordEmbed / buildNtfyMessage / buildTelegramMessage（纯渲染函数，只依赖 t() + 常量 + 辅助函数）。

const { t } = require('../core/i18n');

// Discord embed 视觉：颜色按事件/稀有度语义化，等级星级，稀有度字形锚
const EMBED_COLOR = {
  autobuy: 0x1ABC9C, login: 0xE74C3C, budget: 0xF39C12, budgetWarn: 0xF1C40F, cancelFailed: 0xE74C3C,
  rarity: { UR: 0xFFB070, SSR: 0xEFD79F, SR: 0xC6A2EE, R: 0x8FB6E0, N: 0x828B96, MECH: 0xC77DFF },
};
const TITLE_STARS = { '傳火': 1, '薪火': 2, '星火': 3, '殘焰': 4, '薪王': 5 };
function embedTruncate(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function embedNum(n) { const x = Number(n); return Number.isFinite(x) ? x.toLocaleString('en-US') : '—'; }
function embedTime(ms) { const t = Number(ms); if (!Number.isFinite(t)) return '—'; const d = new Date(t); const p = function (x) { return String(x).padStart(2, '0'); }; return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); }

function buildDiscordEmbed(kind, info) {
  const ts = new Date().toISOString();
  const footerBase = { icon_url: 'https://kp.m-team.cc/favicon.ico' };

  if (kind === 'buy' || kind === 'autobuy') {
    const price = info.price;
    const rarity = info.rarity || '';
    const priceTxt = (price != null ? t('discord.priceMagic', { price: price }) : '—');
    let titleField = '';
    if (info.title) {
      const stars = TITLE_STARS[info.title];
      titleField = info.title + (stars ? ' ' + '★'.repeat(stars) : '');
    }
    const head = kind === 'autobuy' ? t('discord.headAutoBuy') : t('discord.headBuy');
    // 详情合并进 description（每行"标签：值"），与 ntfy/Telegram 排版一致
    const descLines = [head];
    descLines.push(t('discord.fieldPrice') + '：' + priceTxt);
    if (rarity) descLines.push(t('discord.fieldRarity') + '：' + rarity);
    if (titleField) descLines.push(t('discord.fieldTitle') + '：' + titleField);
    const embed = {
      title: embedTruncate(info.name || t('discord.fallbackName'), 80),
      description: descLines.join('\n'),
      color: EMBED_COLOR.rarity[rarity] || 0x2ECC71,
      footer: Object.assign({ text: (kind === 'autobuy' ? t('discord.footerAutoBuy') : t('discord.footerBuy')) }, footerBase),
      timestamp: ts,
    };
    if (info.url) embed.url = info.url;
    if (info.poster) embed.image = { url: 'https://wsrv.nl/?url=' + encodeURIComponent(info.poster) + '&w=700&h=1000&fit=cover' }; // 卡片海报（底部大图，走 wsrv.nl 代理 resize，避免防盗链/过大）
    return embed;
  }
  if (kind === 'login') {
    const descLines = [t('discord.loginDesc', { url: (info.url || t('discord.loginUnknownUrl')) })];
    if (info.lastRoundTime) descLines.push(t('discord.fieldLastRound') + '：' + embedTime(info.lastRoundTime));
    if (info.misses != null) descLines.push(t('discord.fieldMisses') + '：' + info.misses);
    return {
      title: t('discord.loginTitle'),
      description: descLines.join('\n'),
      color: EMBED_COLOR.login,
      footer: Object.assign({ text: t('discord.loginFooter') }, footerBase),
      timestamp: ts,
    };
  }
  if (kind === 'budget') {
    const descLines = [t('discord.budgetReasonExhausted') + t('discord.budgetDescSuffix')];
    descLines.push(t('discord.fieldBudgetRemaining') + '：' + embedNum(info.remaining));
    descLines.push(t('discord.fieldBalance') + '：' + embedNum(info.bonus));
    if (info.pauseThreshold != null) descLines.push(t('discord.fieldPauseThreshold') + '：' + embedNum(info.pauseThreshold));
    if (info.bought) descLines.push(t('discord.fieldAutoBuyThisRunName') + '：' + info.bought + ' ' + t('common.unitCards') + (info.autoSpent ? ' / ' + embedNum(info.autoSpent) + ' ' + t('common.magic') : ''));
    return {
      title: t('discord.budgetTitle'),
      description: descLines.join('\n'),
      color: EMBED_COLOR.budget,
      footer: Object.assign({ text: t('discord.budgetFooter') }, footerBase),
      timestamp: ts,
    };
  }
  if (kind === 'budgetWarn') {
    const descLines = [t('discord.budgetWarnDesc', { percent: (info.percent || '') })];
    descLines.push(t('discord.fieldBudgetUsable') + '：' + embedNum(info.usable));
    descLines.push(t('discord.fieldBudgetTotal') + '：' + embedNum(info.total));
    descLines.push(t('discord.fieldBalance') + '：' + embedNum(info.bonus));
    return {
      title: t('discord.budgetWarnTitle'),
      description: descLines.join('\n'),
      color: EMBED_COLOR.budgetWarn,
      footer: Object.assign({ text: t('discord.budgetWarnFooter') }, footerBase),
      timestamp: ts,
    };
  }
  if (kind === 'cancelFailed') {
    const descLines = [
      t('discord.cancelFailedDesc', { name: embedTruncate(info.name || t('discord.fallbackName'), 80), orderId: (info.orderId != null ? String(info.orderId) : '') }),
      (info.price != null ? t('discord.fieldPrice') + '：' + t('discord.priceMagic', { price: info.price }) : ''),
      (info.rarity ? t('discord.fieldRarity') + '：' + info.rarity : ''),
      (info.url || ''),
    ].filter(Boolean);
    const embed = {
      title: t('discord.cancelFailedTitle'),
      description: descLines.join('\n'),
      color: EMBED_COLOR.cancelFailed,
      footer: Object.assign({ text: t('discord.cancelFailedFooter') }, footerBase),
      timestamp: ts,
    };
    if (info.url) embed.url = info.url;
    return embed;
  }
  if (kind === 'apiKeyInvalid') {
    return {
      title: t('notify.apiKeyInvalidTitle'),
      description: t('notify.apiKeyInvalidMsg'),
      color: EMBED_COLOR.login,
      footer: Object.assign({ text: t('notify.apiKeyInvalidTitle') }, footerBase),
      timestamp: ts,
    };
  }
  if (kind === 'test') {
    return {
      title: t('common.testTitle'),
      description: t('common.testBody'),
      color: 0x3fb950,
      footer: Object.assign({ text: t('common.appName') }, footerBase),
      timestamp: ts,
    };
  }
  return null;
}

const NTFY_PRIORITY = { buy: 4, autobuy: 4, login: 4, apiKeyInvalid: 4, budget: 5, budgetWarn: 4, cancelFailed: 5 }; // ntfy 优先级 1-5：3=default 4=high 5=max

// ntfy 消息渲染：把与 Discord embed 相同的 info 渲染成 markdown { title, body, tags, priority }
function buildNtfyMessage(kind, info) {
  info = info || {};
  if (kind === 'buy' || kind === 'autobuy') {
    const price = info.price;
    const rarity = info.rarity || '';
    const name = embedTruncate(info.name || t('ntfy.fallbackName'), 120);
    let titleField = '';
    if (info.title) { const stars = TITLE_STARS[info.title]; titleField = info.title + (stars ? ' ' + '★'.repeat(stars) : ''); }
    const lines = [
      '《' + name + '》',
      (price != null ? t('ntfy.bodyPriceLine', { price: '**' + price + '**' }) : ''),
      (rarity ? t('ntfy.fieldRarity') + '：' + rarity : ''),
      (titleField ? t('ntfy.fieldTitle') + '：' + titleField : ''),
    ].filter(Boolean);
    return {
      title: (kind === 'autobuy' ? t('ntfy.headAutoBuy') : t('ntfy.headBuy')),
      body: lines.join('\n'),
      tags: 'shopping_cart',
      priority: NTFY_PRIORITY[kind] || 3,
    };
  }
  if (kind === 'login') {
    const lines = [t('ntfy.loginBody', { url: (info.url || t('ntfy.loginUnknownUrl')) })];
    if (info.lastRoundTime) lines.push(t('ntfy.fieldLastRound') + '：' + embedTime(info.lastRoundTime));
    if (info.misses != null) lines.push(t('ntfy.fieldMisses') + '：' + info.misses);
    return { title: t('ntfy.loginTitle'), body: lines.join('\n'), tags: 'warning', priority: NTFY_PRIORITY.login };
  }
  if (kind === 'budget') {
    const lines = [t('ntfy.budgetReason') + t('ntfy.budgetDescSuffix')];
    lines.push(t('ntfy.fieldBudgetRemaining') + '：' + embedNum(info.remaining));
    lines.push(t('ntfy.fieldBalance') + '：' + embedNum(info.bonus));
    if (info.pauseThreshold != null) lines.push(t('ntfy.fieldPauseThreshold') + '：' + embedNum(info.pauseThreshold));
    if (info.bought) lines.push(t('ntfy.fieldAutoBuyThisRun') + '：' + info.bought + ' ' + t('common.unitCards') + (info.autoSpent ? ' / ' + embedNum(info.autoSpent) + ' ' + t('common.magic') : ''));
    return { title: t('ntfy.budgetTitle'), body: lines.join('\n'), tags: 'cd', priority: NTFY_PRIORITY.budget };
  }
  if (kind === 'budgetWarn') {
    const lines = [t('ntfy.budgetWarnReason', { percent: (info.percent || '') })];
    lines.push(t('ntfy.fieldBudgetUsable') + '：' + embedNum(info.usable));
    lines.push(t('ntfy.fieldBudgetTotal') + '：' + embedNum(info.total));
    lines.push(t('ntfy.fieldBalance') + '：' + embedNum(info.bonus));
    return { title: t('ntfy.budgetWarnTitle'), body: lines.join('\n'), tags: 'warning', priority: NTFY_PRIORITY.budgetWarn };
  }
  if (kind === 'cancelFailed') {
    const lines = [
      '《' + embedTruncate(info.name || t('ntfy.fallbackName'), 120) + '》',
      t('ntfy.cancelFailedBody', { orderId: (info.orderId != null ? String(info.orderId) : '') }),
      (info.url || ''),
    ].filter(Boolean);
    return { title: t('ntfy.cancelFailedTitle'), body: lines.join('\n'), tags: 'warning', priority: NTFY_PRIORITY.cancelFailed };
  }
  if (kind === 'apiKeyInvalid') {
    return { title: t('notify.apiKeyInvalidTitle'), body: t('notify.apiKeyInvalidMsg'), tags: 'warning', priority: NTFY_PRIORITY.apiKeyInvalid };
  }
  if (kind === 'test') {
    return { title: t('common.testTitle'), body: t('common.testBody'), tags: 'white_check_mark', priority: 3 };
  }
  return null;
}

function tgEscape(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// Telegram 消息渲染：返回 { text, photo }。text 为 HTML（<b> 加粗、卡名/URL 转义）；photo 为可选海报 URL（走 wsrv.nl 代理，与 Discord embed 同源）
function buildTelegramMessage(kind, info) {
  info = info || {};
  if (kind === 'buy' || kind === 'autobuy') {
    const price = info.price;
    const rarity = info.rarity || '';
    const name = tgEscape(embedTruncate(info.name || t('telegram.fallbackName'), 120));
    let titleField = '';
    if (info.title) { const stars = TITLE_STARS[info.title]; titleField = tgEscape(info.title) + (stars ? ' ' + '★'.repeat(stars) : ''); }
    const lines = [
      '<b>' + (kind === 'autobuy' ? t('telegram.headAutoBuy') : t('telegram.headBuy')) + '</b>',
      '<b>《' + name + '》</b>',
      (price != null ? t('telegram.bodyPriceLine', { price: '<b>' + price + '</b>' }) : ''),
      (rarity ? t('telegram.fieldRarity') + '：' + tgEscape(rarity) : ''),
      (titleField ? t('telegram.fieldTitle') + '：' + titleField : ''),
    ].filter(Boolean);
    // 海报图（wsrv.nl 代理 resize，避免防盗链 / 过大；与 Discord embed 同源）
    let photo = null;
    if (info.poster) photo = 'https://wsrv.nl/?url=' + encodeURIComponent(info.poster) + '&w=700&h=1000&fit=cover';
    return { text: lines.join('\n'), photo };
  }
  if (kind === 'login') {
    const lines = [
      '<b>' + t('telegram.loginTitle') + '</b>',
      t('telegram.loginBody', { url: tgEscape(info.url || t('telegram.loginUnknownUrl')) }),
    ];
    if (info.lastRoundTime) lines.push(t('telegram.fieldLastRound') + '：' + embedTime(info.lastRoundTime));
    if (info.misses != null) lines.push(t('telegram.fieldMisses') + '：' + info.misses);
    return { text: lines.join('\n'), photo: null };
  }
  if (kind === 'budget') {
    const lines = [
      '<b>' + t('telegram.budgetTitle') + '</b>',
      tgEscape(t('telegram.budgetReason')) + t('telegram.budgetDescSuffix'),
      t('telegram.fieldBudgetRemaining') + '：' + embedNum(info.remaining),
      t('telegram.fieldBalance') + '：' + embedNum(info.bonus),
    ];
    if (info.pauseThreshold != null) lines.push(t('telegram.fieldPauseThreshold') + '：' + embedNum(info.pauseThreshold));
    if (info.bought) lines.push(t('telegram.fieldAutoBuyThisRun') + '：' + info.bought + ' ' + t('common.unitCards') + (info.autoSpent ? ' / ' + embedNum(info.autoSpent) + ' ' + t('common.magic') : ''));
    return { text: lines.join('\n'), photo: null };
  }
  if (kind === 'budgetWarn') {
    const lines = [
      '<b>' + t('telegram.budgetWarnTitle') + '</b>',
      t('telegram.budgetWarnReason', { percent: tgEscape(info.percent) }),
      t('telegram.fieldBudgetUsable') + '：' + embedNum(info.usable),
      t('telegram.fieldBudgetTotal') + '：' + embedNum(info.total),
      t('telegram.fieldBalance') + '：' + embedNum(info.bonus),
    ];
    return { text: lines.join('\n'), photo: null };
  }
  if (kind === 'cancelFailed') {
    const lines = [
      '<b>' + t('telegram.cancelFailedTitle') + '</b>',
      '<b>《' + tgEscape(embedTruncate(info.name || t('telegram.fallbackName'), 120)) + '》</b>',
      t('telegram.cancelFailedBody', { orderId: tgEscape(info.orderId != null ? String(info.orderId) : '') }),
      (info.url ? tgEscape(info.url) : ''),
    ].filter(Boolean);
    return { text: lines.join('\n'), photo: null };
  }
  if (kind === 'apiKeyInvalid') {
    return { text: '<b>' + t('notify.apiKeyInvalidTitle') + '</b>\n' + t('notify.apiKeyInvalidMsg'), photo: null };
  }
  if (kind === 'test') {
    return { text: '<b>' + tgEscape(t('common.testTitle')) + '</b>\n' + tgEscape(t('common.testBody')), photo: null };
  }
  return null;
}

module.exports = { buildDiscordEmbed, buildNtfyMessage, buildTelegramMessage };
