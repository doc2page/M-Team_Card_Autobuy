// 入口：加载 .env → 启动 Fastify + scheduler（npm start 和 Dockerfile CMD 都走这里）
require('./core/env').loadDotEnv();
const { start } = require('./api/server');
start().catch((e) => { console.error('[fatal]', e); process.exit(1); });
