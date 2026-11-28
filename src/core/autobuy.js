const { isMechCard, mechTypeOf } = require('./helpers');

// 阈值判定：对本页有效卖单逐张比对（普通卡按 rarity、机制卡按 mechType），出价 ≤ 阈值者为候选，按价升序（先买便宜的）。
// 纯函数。输入 = recent 的 order 结构（price 挂单价，字段扁平在顶层）；side/status 过滤由调用方（round.js）完成。
function checkRecent(st, items) {
  const ab = (st.config && st.config.autoBuy) || {};
  if (!ab.enabled) return [];
  const rarOn = new Set(ab.rarities || []);
  const rarLimits = ab.maxPriceByRarity || {};
  const mechOn = new Set(ab.mechTypes || []);
  const mechLimits = ab.maxPriceByMech || {};
  const out = [];
  for (const it of (items || [])) {
    const price = Number(it.price);
    if (!Number.isFinite(price)) continue;
    let limit = 0;
    if (isMechCard(it)) {
      const t = mechTypeOf(it);
      if (!t || !mechOn.has(t)) continue;
      limit = Number(mechLimits[t]) || 0;
    } else {
      if (!rarOn.has(it.rarity)) continue;
      limit = Number(rarLimits[it.rarity]) || 0;
    }
    if (limit <= 0) continue;   // 未设阈值不自动买（安全：必须明确出价）
    if (price <= limit) {
      out.push({
        variant: { filmId: it.filmId, rarity: it.rarity, provenance: it.provenance },
        filmName: it.filmName || '', expectPrice: price, poster: it.poster || '',
        rarity: it.rarity || '', title: it.title || '', maxPrice: limit,
      });
    }
  }
  out.sort((a, b) => a.expectPrice - b.expectPrice);
  return out;
}

// 单张购买原语（购买链逐张调用，写操作天然单链）。
// st = 调用方已读好的 state（轮首快照），买前不读库；成交后预算由 buyCard 的 addBudgetSpent 事务原子扣减，
// 本函数用返回的 spent 就地累加 st，使同轮后续各张的预算判断基于最新值（不落盘，仅本轮内存态）。
// deps = { store, buyCard, notify, computeUsable, buildDetailUrl, isMechCard, onBudgetExhausted }。
// 返回 { code, spent, reason }：
//   'ok'   成交（spent=成交价；已 notify + 写 autoBuyHistory/autoBuyThisRound）
//   'fail' 单张失败，可继续买下一张：reason = 'unfilled'（抢不到，卖单已被买走）| 'buy_failed'（接口报错/网络/超时）
//   'stop' 停止本轮购买（调用方应放弃剩余候选）：reason = no_budget | exhausted(已回调 onBudgetExhausted) | cant_afford | auth_failed(已 notify)
async function buyOne(deps, tgt, st) {
  const u = deps.computeUsable(st);
  if (u.bTotal <= 0) return { code: 'stop', reason: 'no_budget' };                     // ① 无预算
  if (u.usable <= u.pauseThreshold) {                                                    // ② 到暂停阈值
    await deps.onBudgetExhausted(u, { bought: 0, autoSpent: 0 });
    return { code: 'stop', reason: 'exhausted' };
  }
  if (tgt.expectPrice > u.usable) return { code: 'stop', reason: 'cant_afford' };       // ③ 不够买这张

  const resp = await deps.buyCard({
    variant: tgt.variant, expectPrice: tgt.expectPrice, filmName: tgt.filmName,
    skipRefresh: true, skipNotify: true, maxPrice: tgt.maxPrice, autobuy: true,
    poster: tgt.poster, rarity: tgt.rarity, title: tgt.title,
  }, deps, st);

  // —— 以下均为成交后的落账，全在 buy 之后，不挡出手 ——
  if (resp && resp.reason === 'auth_failed') { deps.notify('apiKeyInvalid', {}).catch(() => {}); return { code: 'stop', reason: 'auth_failed' }; }
  if (resp && resp.ok && resp.confirmed) {
    const spent = Number(resp.price) || 0;
    // 本轮内存态就地累加（config.budget.spent 已由 buyCard 原子落盘，这里只同步快照供后续各张判断）
    st.config = Object.assign({}, st.config, { budget: Object.assign({}, (st.config && st.config.budget) || {}, { spent: ((st.config && st.config.budget && Number(st.config.budget.spent)) || 0) + spent }) });
    deps.notify('autobuy', {
      name: tgt.filmName || '', price: resp.price, url: deps.buildDetailUrl(tgt.variant),
      poster: tgt.poster || '', rarity: deps.isMechCard(tgt.variant) ? 'MECH' : tgt.rarity, title: tgt.title || '',
    }).catch(() => {});   // fire-and-forget（推送后台发，不阻塞下一张买）
    // 先同步更新快照（同轮多张 concat 不丢条），再后台落盘（写库不阻塞下一张买；购买恒单链故并发写安全）
    st.autoBuyHistory = (st.autoBuyHistory || []).concat([String(resp.trade && resp.trade.id)]);
    st.autoBuyThisRound = (st.autoBuyThisRound || 0) + 1;
    deps.store.set({ autoBuyHistory: st.autoBuyHistory, autoBuyThisRound: st.autoBuyThisRound }).catch(() => {});
    return { code: 'ok', spent };
  }
  return { code: 'fail', reason: (resp && resp.reason) || 'buy_failed' };   // unfilled=抢不到 / buy_failed=接口或网络错（仅日志分类用）
}

module.exports = { checkRecent, buyOne };
