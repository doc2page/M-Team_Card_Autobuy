// 纯函数集合：稀有度 / 机制卡判定 / 时间解析 / 详情页 URL。

// 稀有度（展示顺序；仅作集合/默认勾选用，顺序无功能影响）
const RARITIES = ['UR', 'SSR', 'SR', 'R', 'N'];

// 机制卡子类型（3 张固定卡，按 type 区分）
const MECH_TYPES = [
  { type: 'mana_voucher', label: '魔力符券' },
  { type: 'single_free',  label: '置顶免费符' },
  { type: 'vip_7d',       label: 'VIP七日符' },
];
const MECH_LABEL = { mana_voucher: '魔力符券', single_free: '置顶免费符', vip_7d: 'VIP七日符' };

// 机制卡判定：variant.provenance==='mech' 或 filmId 以 'mech:' 开头。
// 入参可为 item（含 .variant）、variant 对象、或扁平交易记录（provenance/filmId 挂顶层），均兼容。
function isMechCard(x) {
  const v = (x && x.variant) || x || {};
  return v.provenance === 'mech' ||
    (typeof v.filmId === 'string' && v.filmId.indexOf('mech:') === 0);
}

// 机制卡子类型：优先取 type 字段，兜底从 filmId(mech:xxx) 推导
function mechTypeOf(it) {
  if (it && it.type) return it.type;
  const v = (it && (it.variant || it)) || {};
  if (typeof v.filmId === 'string' && v.filmId.indexOf('mech:') === 0) return v.filmId.slice(5);
  return '';
}

// "2026-07-24 19:55:36" → 时间戳（按本地时区）；解析失败返回 NaN（与 Date.getTime() 语义一致）
function parseMtTime(s) {
  if (!s) return NaN;
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  const d = new Date(s);
  return isNaN(d.getTime()) ? NaN : d.getTime();
}

// 详情页 URL：入参可为 variant 对象、item（含 .variant）、或扁平交易记录
function buildDetailUrl(x) {
  const v = (x && x.variant) || x || {};
  const q = new URLSearchParams({
    filmId: v.filmId || '',
    rarity: v.rarity || '',
    provenance: v.provenance || '',
  });
  return 'https://kp.m-team.cc/cards/market/detail?' + q.toString();
}

module.exports = {
  RARITIES,
  MECH_TYPES,
  MECH_LABEL,
  isMechCard,
  mechTypeOf,
  parseMtTime,
  buildDetailUrl,
};
