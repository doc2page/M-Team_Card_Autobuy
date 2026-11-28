// Fastify 服务：静态前端（web/）+ /api/* JSON 路由。
// build() 只装配应用（不 listen、不起 scheduler）；start() 是生产入口（listen + scheduler）。
const Fastify = require('fastify');
const fastifyStatic = require('@fastify/static');
const path = require('node:path');
const { routes } = require('./routes');
const store = require('../store/db');
const scheduler = require('../scheduler/round');
const { setLang } = require('../core/i18n');
const { settleBeforeExit } = require('../core/shutdown');

// 优雅退出：撤单在后台跑、不阻塞购买链，故退出时可能有在途的后台撤单——
// 直接被杀会让重试中的撤单丢失（买单残留在站点上，且没走 cancelFailed 存表/通知）。
// 等待逻辑在 core/shutdown.js；这里只做信号接线 + 关库 + exit。
// ⚠ 信号路径以 Linux 容器为准（Windows 上 Node 进程收不到真实的 SIGTERM）。
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) { console.log('[api] shutdown already in progress'); return; }
  shuttingDown = true;
  const r = await settleBeforeExit({ stopScheduler: () => scheduler.stop() });
  console.log('[api] ' + signal + ' received, shutting down' + (r.waited ? ' (waited ' + r.waitedMs + 'ms for pending cancel(s))' : ''));
  if (r.stillPending > 0) console.warn('[api] ' + r.stillPending + ' cancel(s) still pending after wait limit, exiting anyway');
  try { store.getDb().close(); } catch (e) { /* 已关闭/未打开 */ }
  process.exit(0);
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { gracefulShutdown(sig).catch((e) => { console.error('[api] shutdown error', e); process.exit(1); }); });

async function build() {
  const st = await store.getAll();
  setLang((st.config && st.config.lang) || 'zh');
  const app = Fastify();
  // __dirname = src/api，上溯两级到 web
  await app.register(fastifyStatic, { root: path.join(__dirname, '..', '..', 'web') });
  await app.register(routes);
  return app;
}

async function start() {
  const app = await build();
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  await app.listen({ port, host });
  console.log('[api] listening on ' + host + ':' + port);
  await store.set({ isRoundRunning: false });   // 启动清理：上次若是崩溃退出，该标志会残留
  const st = await store.getAll();
  if (st.schedulerRunning !== false) scheduler.start();   // 按持久化的启停状态恢复：停止态（false）不自动启动
  return app;
}

module.exports = { build, start };
