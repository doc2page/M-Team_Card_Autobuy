// 统一推送编排：notify(kind, info) 读 store 的 notify 配置，三通道并行发送，best-effort
// （异常吞掉，绝不影响成交主流程）。单次 getAll + 三个 send。

const store = require('../store/db');
const { sendDiscord } = require('./discord');
const { sendNtfy } = require('./ntfy');
const { sendTelegram } = require('./telegram');

async function notify(kind, info) {
  let cfg;
  try {
    const st = await store.getAll();
    cfg = (st.config && st.config.notify) || {};
  } catch (e) { return; }
  if (!cfg.enabled) return;
  info = Object.assign({}, info, { kind });
  const tasks = [];
  if (cfg.discordEnabled && cfg.discordWebhookUrl) {
    tasks.push(sendDiscord(info, cfg).catch((e) => console.warn('[push] discord failed', e.message)));
  }
  if (cfg.ntfy && cfg.ntfy.enabled && cfg.ntfy.server && cfg.ntfy.topic) {
    tasks.push(sendNtfy(info, cfg.ntfy).catch((e) => console.warn('[push] ntfy failed', e.message)));
  }
  if (cfg.telegram && cfg.telegram.enabled && cfg.telegram.botToken && cfg.telegram.chatId) {
    tasks.push(sendTelegram(info, cfg.telegram).catch((e) => console.warn('[push] telegram failed', e.message)));
  }
  await Promise.all(tasks);
}
module.exports = { notify };
