// Discord 推送（send）：webhook 方式——一条 URL 即全部配置，且泄露影响面小（只能往该频道发消息）；
// 限速 ~30 msg/min，低频购买通知无压力。
// UA：Discord 的 Cloudflare 要求 bot UA 为 DiscordBot(url, version) 格式。
// 代理支持：cfg.discordProxy 填 http(s):// 代理 URL → undici ProxyAgent（支持 HTTP 端口，Clash/V2Ray 可用；SOCKS5 暂不支持）。

const { buildDiscordEmbed } = require('./build');

async function sendDiscord(info, cfg) {
  const embed = buildDiscordEmbed(info.kind, info);
  if (!embed) return;
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'DiscordBot(https://github.com/local/mteam-card-autobuy, 1.0)',
  };
  // embed 包在 { embeds: [embed] } 里；URL 本身即凭据，无需 Authorization
  const opts = { method: 'POST', headers, body: JSON.stringify({ embeds: [embed] }) };
  // 可选代理（国内访问需走代理）：cfg.discordProxy 设置则用 undici ProxyAgent 作 dispatcher
  if (cfg.discordProxy) {
    const { ProxyAgent } = require('undici');
    opts.dispatcher = new ProxyAgent(cfg.discordProxy);
  }
  await fetch(cfg.discordWebhookUrl, opts);
}
module.exports = { sendDiscord };
