// 限价购买核心：buyCard（买）/ cancelBuyOrder（撤单）/ cancelInBackground（后台撤单 + 失败兜底）。
// 所有依赖经 deps 注入（store/mtFetch/notify/computeUsable/isMechCard/buildDetailUrl）。
// 成交后写 trades 表（供 Web 查询）+ 推送通知（best-effort）。

// deps 可选覆盖：CANCEL_RETRY（撤单重试次数）/ CANCEL_RETRY_DELAY（重试间隔 ms）/ CANCEL_TIMEOUT（单次撤单请求超时 ms）
const DEFAULTS = { CANCEL_RETRY: 3, CANCEL_RETRY_DELAY: 300, CANCEL_TIMEOUT: 3000 };

// 撤单：body={orderId:Number}，code='0' 成功。重试 CANCEL_RETRY 次（覆盖 API_KEY_INVALID/网络抖动）。
// 单次请求超时用短超时（deps.CANCEL_TIMEOUT，默认 3s）——撤单在后台跑，不该被 15s 默认超时 × 重试拖成几十秒。
async function cancelBuyOrder(orderId, deps) {
  const retry = deps.CANCEL_RETRY || DEFAULTS.CANCEL_RETRY;
  const delay = deps.CANCEL_RETRY_DELAY || DEFAULTS.CANCEL_RETRY_DELAY;
  for (let i = 0; i < retry; i++) {
    try {
      const r = await deps.mtFetch('/api/pt-card/market/cancel', { orderId: Number(orderId) }, deps.apiKey, deps.CANCEL_TIMEOUT || DEFAULTS.CANCEL_TIMEOUT);
      if (r && String(r.code) === '0') return true;
    } catch (e) { /* API_KEY_INVALID/网络：继续重试 */ }
    if (i < retry - 1) await new Promise((res) => setTimeout(res, delay));
  }
  return false;
}

// 后台撤单 + 失败兜底（存 cancel_failed_orders 表 + 推送 cancelFailed，提醒用户到站点手动撤）。
// 购买链不等它：抢不到的单不必同步撤，撤晚了也无风险（限价单即使极端情况下成交，也是按期望价买到了想要的卡）。
// 返回 Promise；调用方 fire-and-forget。
async function cancelInBackground(orderId, variant, expectPrice, detailUrl, rarityTag, msg, deps) {
  pendingCancels.add(1);
  try {
    const cancelled = await cancelBuyOrder(orderId, deps);
    if (!cancelled) {
      await addCancelFailedOrder({
        orderId: Number(orderId), filmId: variant.filmId, rarity: variant.rarity,
        provenance: variant.provenance, price: expectPrice, url: detailUrl, ts: Date.now(),
      }, deps);
      deps.notify('cancelFailed', {
        name: msg.filmName || '', price: expectPrice, rarity: rarityTag, url: detailUrl, orderId,
      }).catch(() => {});
    }
    return cancelled;
  } finally {
    pendingCancels.add(-1);
  }
}

// 在途后台撤单计数：进程退出前等它们落地（否则重试中的撤单会丢，买单残留在站点上且没走失败通知）。
// waitPendingCancels 最多等 maxMs；到点仍未完成则不阻塞退出（这些单若最终撤单失败将无记录）。上限见 core/shutdown.js。
const pendingCancels = { n: 0, add(d) { this.n = Math.max(0, this.n + d); if (this.n === 0 && this._resolve) { const r = this._resolve; this._resolve = null; r(); } } };
function pendingCancelCount() { return pendingCancels.n; }
function waitPendingCancels(maxMs) {
  if (pendingCancels.n === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pendingCancels._resolve = null; resolve(); }, maxMs);
    pendingCancels._resolve = () => { clearTimeout(timer); resolve(); };
  });
}

// 记录 cancel 撤单失败的残留挂单（专用表，供 Web 查看）
async function addCancelFailedOrder(rec, deps) {
  if (!rec || rec.orderId == null) return;
  await deps.store.addCancelFailed(rec);
}

// buyCard：限价买，filled 成交 / open 挂单则 cancel。deps 注入全部依赖。
// 三道预算闸：budget_not_set（未设预算）/ budget_insufficient（超过可用额度）/ over_threshold（超过 maxPrice 阈值）。
// buy 的限价语义本身是安全门：绝不按高于 price 成交（要么 ≤price 吃单 status=filled，要么自动挂买单 status=open）。
// 第三参 st 可选：传入则复用调用方已读的 state（买前不读库，出手更快）；不传则自行读库。
async function buyCard(msg, deps, st) {
  const variant = msg.variant || {};
  const expectPrice = Number(msg.expectPrice);
  if (!st) st = await deps.store.getAll();
  const u = deps.computeUsable(st);
  if (u.bTotal <= 0) return { ok: false, reason: 'budget_not_set' };
  if (!Number.isFinite(expectPrice) || expectPrice < 0) return { ok: false, reason: 'buy_failed' }; // 无效价格安全门（NaN/负值）；0 放行（支持 0 价挂单）
  if (Number.isFinite(expectPrice) && expectPrice > u.usable) {
    return { ok: false, reason: 'budget_insufficient', usable: u.usable, remaining: u.remaining, bonus: u.bonus };
  }
  // 价格上限硬校验（调用方传 maxPrice = 该分类设定的价格上限；0 = 不设）
  const maxPrice = Number(msg.maxPrice) || 0;
  if (maxPrice > 0 && Number.isFinite(expectPrice) && expectPrice > maxPrice) {
    return { ok: false, reason: 'over_threshold', expectPrice: expectPrice, limit: maxPrice };
  }

  // buy：price = 卖单挂单价（限价 = 最高愿付价）
  let json;
  try {
    json = await deps.mtFetch('/api/pt-card/market/buy', {
      filmId: variant.filmId, rarity: variant.rarity, provenance: variant.provenance, price: expectPrice,
    }, deps.apiKey);
  } catch (e) {
    if (e && /API_KEY_INVALID/.test(e.message)) return { ok: false, reason: 'auth_failed' };
    return { ok: false, reason: 'buy_failed' };  // 网络 / 其它错
  }
  if (!json || String(json.code) !== '0' || !json.data) return { ok: false, reason: 'buy_failed' };

  const data = json.data;
  const detailUrl = deps.buildDetailUrl(variant);
  const rarityTag = deps.isMechCard(variant) ? 'MECH' : (msg.rarity || variant.rarity || '');

  // 成交：status=filled，data.trade 含完整成交信息（id/price/fee/buyerId/sellerId/tradedAt）
  if (data.status === 'filled' && data.trade) {
    const trade = data.trade;
    // 成交是权威时刻：原子扣减预算池已花费（事务内读-改-写，防并发 RMW 竞态丢失扣减）
    await deps.store.addBudgetSpent(Number(trade.price) || 0);
    // 写 trades 表（Web 查询用）：补全 variant/msg 维度字段
    await deps.store.addTrade(Object.assign({}, trade, {
      filmId: variant.filmId, filmName: msg.filmName || '', rarity: variant.rarity,
      provenance: variant.provenance, title: msg.title || '', poster: msg.poster || '',
    }));
    // best-effort 通知（push 层实现：autobuy/buy 两类）
    if (!msg.skipNotify) {
      deps.notify(msg.autobuy ? 'autobuy' : 'buy', {
        name: msg.filmName || '', price: trade.price, url: detailUrl, poster: msg.poster || '',
        rarity: rarityTag, title: msg.title || '',
      }).catch(() => {});   // fire-and-forget（推送后台发，不阻塞）
    }
    return { ok: true, confirmed: true, price: trade.price, trade: trade };
  }

  // 未成交：status=open（卖单不在/已提价）→ buy 自动挂了一个买单，必须 cancel 撤掉，否则可能被意外成交。
  // 撤单放后台：不挡购买链继续买下一张
  if (data.status === 'open' && data.orderId != null) {
    const p = cancelInBackground(data.orderId, variant, expectPrice, detailUrl, rarityTag, msg, deps)
      .catch((e) => console.warn('[buy] background cancel error: ' + (e && e.message)));
    return { ok: false, confirmed: false, reason: 'unfilled', url: detailUrl, cancelTask: p };
  }

  return { ok: false, reason: 'buy_failed' };  // 其它异常 status
}

module.exports = { buyCard, cancelBuyOrder, cancelInBackground, addCancelFailedOrder, pendingCancelCount, waitPendingCancels };
