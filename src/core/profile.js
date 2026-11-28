const { mtFetch } = require('./mtfetch');
async function fetchProfile(apiKey, store) {
  const json = await mtFetch('/api/member/profile', {}, apiKey);
  if (json && json.code === '0' && json.data) {
    const d = json.data;
    const mc = d.memberCount || {};   // 账户魔力在 data.memberCount.bonus（嵌套在 memberCount 下，非顶层）
    await store.setProfile({ id: d.id, username: d.username, bonus: Number(mc.bonus) || 0 });
  }
}
module.exports = { fetchProfile };
