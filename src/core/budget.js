// 预算可用额度。usable = 纯预算剩余（预算总额 − 已花费），不叠加账户魔力——
// 账户魔力不足时购买会在 API 侧失败，记入日志的失败数。
// bonus 仅为 web 状态卡显示而返回（页面加载时经 GET /api/profile 刷新）。
function computeUsable(st) {
  const budget = (st && st.config && st.config.budget) || { total: 0, spent: 0 };
  const bTotal = Number(budget.total) || 0;
  const spent = Number(budget.spent) || 0;
  const remaining = bTotal - spent;
  const bonus = Number(st && st.profile && st.profile.bonus) || 0;
  const usable = remaining;
  const pauseThreshold = Number(budget.pauseThreshold) || 0;
  return { bTotal, spent, remaining, bonus, usable, pauseThreshold };
}

module.exports = { computeUsable };
