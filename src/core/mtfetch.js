// M-Team API 请求封装：apiKey 由调用方传入。
// API base 可配置：config.apiBase（web 配置页自由输入——切 .io/自建反代场景），空/未设 = 默认 .cc。
// API 代理可配置：config.apiProxy（http(s):// 代理 URL → undici ProxyAgent，Clash/V2Ray 可用，SOCKS5 不支持），
// 空/未设 = 直连。base+proxy 进程内缓存（首次请求读库，之后零 I/O）；PUT /api/config 写入时调 invalidateApiCfg() 失效。
const store = require('../store/db');
const MT_API_BASE = 'https://api.m-team.cc';

// base/proxy 缓存：null = 未加载。失效后下一次请求重新读库（config 行单条同步读，轻量）。
let apiCfg = null;
function invalidateApiCfg() { apiCfg = null; }

function loadApiCfg() {
  try {
    const cfg = store.getConfigSync();
    const base = (typeof cfg.apiBase === 'string' && cfg.apiBase.trim()) || MT_API_BASE;
    const proxy = (typeof cfg.apiProxy === 'string' && cfg.apiProxy.trim()) || '';
    return { base, proxy };
  } catch (e) { return { base: MT_API_BASE, proxy: '' }; }
}
function currentApiCfg() {
  if (!apiCfg) apiCfg = loadApiCfg();
  return apiCfg;
}

// ProxyAgent 模块级缓存（复用连接池；URL 变更时重建并关旧）
let proxyAgent = null;
let proxyAgentUrl = null;
function getProxyAgent(url) {
  if (!url) return undefined;
  if (!proxyAgent || proxyAgentUrl !== url) {
    const { ProxyAgent } = require('undici');
    const old = proxyAgent;
    proxyAgent = new ProxyAgent(url);
    proxyAgentUrl = url;
    if (old) { try { old.close(); } catch (e) {} }
  }
  return proxyAgent;
}

async function mtFetch(path, body, apiKey, timeout) {
  if (!apiKey) throw new Error('NO_API_KEY');
  const ms = Number(timeout) || 15000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const { base, proxy } = currentApiCfg();
    const opts = {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: ctrl.signal,
    };
    const dispatcher = getProxyAgent(proxy);
    if (dispatcher) opts.dispatcher = dispatcher;
    const res = await fetch(base + path, opts);
    const json = await res.json().catch(() => ({}));
    // 401 双重检查：HTTP 401 或 body.code==='401'（鉴权失败时有的响应是 HTTP 200 + body.code 401）
    if (res.status === 401 || (json && String(json.code) === '401')) {
      throw new Error('API_KEY_INVALID');
    }
    return json;
  } catch (e) {
    if (e && (e.name === 'AbortError' || /aborted/i.test(e.message))) {
      throw new Error('REQUEST_TIMEOUT');
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// 验证 key：POST /api/member/profile，code==='0' 算有效（用已保存的 apiBase/apiProxy 验证——改后先「保存配置」再验 key）
async function verifyApiKey(apiKey) {
  try {
    const json = await mtFetch('/api/member/profile', {}, apiKey);
    return !!(json && json.code === '0');
  } catch (e) {
    if (e && /API_KEY_INVALID/.test(e.message)) return false; // 确实无效
    throw e; // 网络/超时——rethrow，由路由判 network
  }
}

module.exports = { mtFetch, verifyApiKey, invalidateApiCfg, MT_API_BASE };
