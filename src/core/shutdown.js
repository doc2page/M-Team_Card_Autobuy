// 优雅退出的「等待」逻辑：与信号投递、process.exit 分离。
// server.js 的信号处理器调用 settleBeforeExit()，拿到结果后自行 exit。
const { waitPendingCancels, pendingCancelCount } = require('./buy');

// 上限须小于 Docker stop 的 10s 宽限：超过会被 SIGKILL，等于没等。
const SHUTDOWN_WAIT_MAX_MS = 8000;

// 停调度 → 等在途后台撤单落地。返回 { waited, waitedMs, stillPending }：
//   waited        = 是否等过（进来时确有在途撤单）
//   waitedMs      = 实际等待时长
//   stillPending  = 返回时仍未完成的在途撤单数（>0 表示到上限放弃等待，这些单若最终撤单失败将无记录）
// deps 可覆盖默认行为：{ stopScheduler, wait, pending, maxMs }
async function settleBeforeExit(deps) {
  const d = Object.assign({
    stopScheduler: () => {},
    wait: waitPendingCancels,
    pending: pendingCancelCount,
    maxMs: SHUTDOWN_WAIT_MAX_MS,
  }, deps || {});
  try { d.stopScheduler(); } catch (e) { /* 停调度失败不阻断退出流程 */ }
  const n = d.pending();
  if (n === 0) return { waited: false, waitedMs: 0, stillPending: 0 };
  const t0 = Date.now();
  await d.wait(d.maxMs);
  return { waited: true, waitedMs: Date.now() - t0, stillPending: d.pending() };
}

module.exports = { settleBeforeExit, SHUTDOWN_WAIT_MAX_MS };
