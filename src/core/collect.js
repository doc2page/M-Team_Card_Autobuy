// 采集源：最新挂单流。/pt-card/market/recent 一次请求返回全市场最新挂单，覆盖所有分类。
const { mtFetch } = require('./mtfetch');

// 最新挂单：全市场按时间倒序（order 结构：id/side/status/price/filmId/rarity/provenance/filmName/poster/title）。
// 返回 data.data 数组（含买卖单、各种状态），side/status 过滤由调用方（round.js）完成。
async function fetchRecentList(pageNumber, pageSize, apiKey) {
  return mtFetch('/api/pt-card/market/recent', { pageNumber, pageSize }, apiKey);
}

module.exports = { fetchRecentList };
