// Telegram 推送（send）：纯 fetch。
// 有 poster → sendPhoto（图 + caption）；否则 sendMessage（纯文本，HTML parse_mode）。
// cfg 即 store.config.notify.telegram（botToken/chatId/enabled/proxy），由 notify.js 传入。
// 注：国内访问 api.telegram.org 被墙，需代理：cfg.proxy 填 http(s):// 代理 URL → undici ProxyAgent（支持 HTTP 端口；SOCKS5 暂不支持）。

const { buildTelegramMessage } = require('./build');

async function sendTelegram(info, cfg) {
  const msg = buildTelegramMessage(info.kind, info);
  if (!msg) return;
  const token = String(cfg.botToken || '').trim();
  const chat = String(cfg.chatId || '').trim();
  if (!token || !chat) return;
  const endpoint = msg.photo ? 'sendPhoto' : 'sendMessage';
  const payload = msg.photo
    ? { chat_id: chat, photo: msg.photo, caption: String(msg.text || ''), parse_mode: 'HTML' }
    : { chat_id: chat, text: String(msg.text || ''), parse_mode: 'HTML', disable_web_page_preview: true };
  const opts = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
  // 国内访问 api.telegram.org 被墙：cfg.proxy 设置则用 undici ProxyAgent 作 dispatcher
  if (cfg.proxy) {
    const { ProxyAgent } = require('undici');
    opts.dispatcher = new ProxyAgent(cfg.proxy);
  }
  await fetch('https://api.telegram.org/bot' + token + '/' + endpoint, opts);
}
module.exports = { sendTelegram };
