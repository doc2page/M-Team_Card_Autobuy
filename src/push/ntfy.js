// ntfy 推送（send）：纯 fetch。
// 必须走 JSON publish API：POST {server}/ 根路径，topic/message/title/tags/priority/markdown 全放 body——
// fetch 的 header 只允许 ISO-8859-1，中文/emoji 标题放 header 会乱码。
// cfg 即 store.config.notify.ntfy（server/topic/token/enabled），由 notify.js 传入。

const { buildNtfyMessage } = require('./build');

async function sendNtfy(info, cfg) {
  const payload = buildNtfyMessage(info.kind, info);
  if (!payload) return;
  const base = String(cfg.server || '').trim().replace(/\/+$/, '');   // 去末尾斜杠
  const topic = String(cfg.topic || '').trim().replace(/^\/+/, '');   // 去前导斜杠
  if (!base || !topic) return;
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.token) headers['Authorization'] = 'Bearer ' + cfg.token;
  // 注意：ntfy 字段是 message（不是 body），与 buildNtfyMessage 返回的 {title, body, tags, priority} 做映射
  const body = JSON.stringify({
    topic: topic,
    message: String(payload.body || ''),
    title: String(payload.title || ''),
    tags: String(payload.tags || '').split(',').map((s) => s.trim()).filter(Boolean),
    priority: payload.priority || 3,
    markdown: true,
  });
  await fetch(base + '/', { method: 'POST', headers, body });
}
module.exports = { sendNtfy };
