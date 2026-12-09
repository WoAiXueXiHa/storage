import {
  SKUS,
  batchMarketUnitPrice,
  ECONOMY,
  freeCrossDockBatches,
  availableCapacitySlots,
  courseInventory,
  calculateOrderWorkload,
  orderPenalty,
  orderRevenue,
  ordersRevenue,
  compareBatchPicking,
  compareRouting,
  type RoutingPolicy,
  type StagingPick,
  outboundTravelFee,
  recommendBatchFifoPicks,
  type ActionFailure,
  type BatchComparison,
  type CustomerOrder,
  type OutboundDraft,
  type Pick,
  type SkuId,
} from '@storage/game-core';
import type { ParkGame } from '../parkUi';
import { Quantity, money } from '../ui';
import { MarketBoard } from '../WorkPanel';

const tabs = { order: '按单摘果', batch: '波次合单', market: '自由市场' } as const;
export type DispatchMode = keyof typeof tabs;

function BatchComparisonBar({
  comparison,
  measured,
}: {
  comparison: BatchComparison;
  measured: boolean;
}) {
  const { savedSteps, savedFee } = comparison;
  const tone = savedFee > 0 ? 'saving' : savedFee < 0 ? 'costlier' : '';
  const conclusion =
    savedFee < 0
      ? `反贵 ${money(Math.abs(savedFee))}，建议拆单或避开重货混拣`
      : `省 ${savedSteps} 步 · ${savedFee === 0 ? '费用打平' : '净省 ' + money(savedFee)}`;
  return (
    <div className={'clipboard-comparison ' + tone} aria-live="polite">
      <strong>{measured ? '本趟实测 vs 单发' : 'FIFO 参考预估 vs 单发'}</strong>
      <span>
        单发 {comparison.soloSteps} 步 · {money(comparison.soloFee)} ／ 合单 {comparison.batchSteps}{' '}
        步 · {money(comparison.batchTotalFee)}
      </span>
      <b>{conclusion}</b>
    </div>
  );
}

export interface DispatchClipboardProps {
  state: ParkGame;
  mode: DispatchMode;
  onModeChange: (mode: DispatchMode) => void;
  orders: readonly CustomerOrder[];
  selectedOrder: CustomerOrder | undefined;
  selectedBatchOrders: readonly CustomerOrder[];
  onToggleBatchOrder: (id: string) => void;
  demand: ReadonlyMap<SkuId, number> | undefined;
  pickedBySku: ReadonlyMap<SkuId, number>;
  preview: OutboundDraft | ActionFailure | null;
  onSelectOrder: (orderId: string) => void;
  fifoOn: boolean;
  onToggleFifo: (on: boolean) => void;
  picks: readonly Pick[];
  stagingPicks: readonly StagingPick[];
  onStagingQty: (batchId: string, quantity: number) => void;
  routing: RoutingPolicy;
  onRoutingChange: (policy: RoutingPolicy) => void;
  onChangePickQty: (slotId: Pick['slotId'], qty: number) => void;
  onRemovePick: (slotId: Pick['slotId']) => void;
  onClearPicks: () => void;
  onDispatch: () => void;
  onClose: () => void;
}

export function DispatchClipboard({
  state,
  mode,
  onModeChange,
  orders,
  selectedOrder,
  selectedBatchOrders,
  onToggleBatchOrder,
  demand,
  pickedBySku,
  preview,
  onSelectOrder,
  fifoOn,
  onToggleFifo,
  picks,
  stagingPicks,
  onStagingQty,
  routing,
  onRoutingChange,
  onChangePickQty,
  onRemovePick,
  onClearPicks,
  onDispatch,
  onClose,
}: DispatchClipboardProps) {
  const wh = state.warehouses.player!;
  const freeBatches = freeCrossDockBatches(state);
  const phase = state.park.phase;
  const fleet = state.park.fleets.player;
  const cap = availableCapacitySlots(fleet);
  const remainingSlots = cap - fleet.usedWorkloadSlots;
  const isBatch = mode === 'batch';
  const selected = isBatch ? selectedBatchOrders : selectedOrder ? [selectedOrder] : [];
  const workload = selected.reduce(
    (sum, o) => sum + calculateOrderWorkload(o.items, o.id.startsWith('rush-')),
    0,
  );
  const capacityShort = mode !== 'market' && remainingSlots < workload;
  const complete = preview?.ok === true && preview.complete;
  const canDispatch =
    complete &&
    (mode === 'market'
      ? phase === 'morning' || phase === 'dispatch'
      : phase === 'dispatch' && !capacityShort && selected.length >= (isBatch ? 2 : 1));
  const comparison =
    isBatch && selected.length >= 2
      ? compareBatchPicking(
          state,
          selected.map((o) => o.id),
          complete ? picks : recommendBatchFifoPicks(state, selected),
          routing,
          complete ? stagingPicks : [],
        )
      : null;

  const usedSlots = picks.map((p) => wh.slots[p.slotId]);
  const routes =
    new Set(usedSlots.map((s) => s.accessX)).size >= 2 ? compareRouting(usedSlots) : null;
  const dockLots = wh.staging.filter((b) => demand?.has(b.skuId));
  return (
    <aside className="clipboard-panel" aria-label="实景拣货工单夹板">
      <div className="clipboard-clip" aria-hidden="true" />
      <header className="clipboard-header">
        <div>
          <strong>{tabs[mode]} · 实景拣货</strong>
          <small>直接点击左侧货架货箱加入路线</small>
        </div>
        <button type="button" className="icon-close" onClick={onClose} aria-label="收起工单夹板">
          ×
        </button>
      </header>

      <div className="clipboard-tabs" role="tablist">
        {(['order', 'batch', 'market'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={mode === tab}
            aria-pressed={mode === tab}
            onClick={() => onModeChange(tab)}
          >
            {tabs[tab]}
          </button>
        ))}
      </div>

      <div className="clipboard-body">
        {mode !== 'market' ? (
          <>
            {orders.length >= (isBatch ? 2 : 1) ? (
              <>
                <div className="clipboard-order-pills">
                  {orders.map((o, idx) => {
                    const rush = o.id.startsWith('rush-');
                    const active = isBatch
                      ? selectedBatchOrders.includes(o)
                      : o.id === selectedOrder?.id;
                    return (
                      <button
                        key={o.id}
                        type="button"
                        className={'order-pill ' + (active ? 'active' : '')}
                        aria-pressed={active}
                        title={o.id}
                        disabled={isBatch && !active && selected.length >= ECONOMY.batchMaxOrders}
                        onClick={() => (isBatch ? onToggleBatchOrder(o.id) : onSelectOrder(o.id))}
                      >
                        <span className="order-pill-name">
                          {isBatch && (active ? '☑ ' : '☐ ')}
                          {rush ? '急单' : `老客 #${idx + 1}`}
                        </span>
                        <small>
                          第 {o.dueDay} 天到期 · {calculateOrderWorkload(o.items, rush)} 格 ·{' '}
                          {money(orderRevenue(o))}
                        </small>
                      </button>
                    );
                  })}
                </div>

                {demand && (
                  <section className="clipboard-card">
                    {isBatch ? (
                      <strong>
                        已选 {selected.length} 单 · 总运力 {workload} 格 · 总营收{' '}
                        {money(ordersRevenue(selected))}
                      </strong>
                    ) : (
                      selectedOrder && (
                        <>
                          <div className="split">
                            <strong className="no-wrap">
                              {selectedOrder.id.startsWith('rush-') ? '中标急单' : '老客户订单'}
                            </strong>
                            <span className="tag-chip">{workload} 格运力</span>
                          </div>
                          <small>
                            单号 {selectedOrder.id} · 营收 {money(orderRevenue(selectedOrder))} · 第{' '}
                            {selectedOrder.dueDay} 天到期 · 违约金{' '}
                            {money(orderPenalty(selectedOrder))}
                          </small>
                        </>
                      )
                    )}

                    <small>
                      本趟需 {workload} 格 · 今日剩余 {remainingSlots} 格运力
                    </small>
                    <ul className="demand-checklist">
                      {[...demand.entries()].map(([skuId, requiredQty]) => {
                        const got = pickedBySku.get(skuId) ?? 0;
                        const done = got >= requiredQty;
                        const { shelf, dock } = courseInventory(wh, skuId);
                        const short = requiredQty - shelf - dock;
                        return (
                          <li key={skuId} className={done ? 'done' : ''}>
                            <span>{done ? '☑' : '☐'}</span>
                            <span>
                              {SKUS[skuId].name}
                              {!done && ` · 还需选 ${requiredQty - got} 件`}
                              {short > 0 && ` · 库存不足 ${short} 件（含月台）`}
                            </span>
                            <b>
                              {got}/{requiredQty}
                            </b>
                          </li>
                        );
                      })}
                    </ul>
                    {dockLots.length > 0 && (
                      <fieldset className="dock-picks">
                        <legend>
                          ⚡ 月台越库直发（0 步 · ¥{ECONOMY.crossDockFeePerBatch}/批
                          {freeBatches > 0 && ` · 今日余 ${freeBatches} 批免费`}）
                        </legend>
                        {dockLots.map((batch) => {
                          const pick = stagingPicks.find((p) => p.batchId === batch.batchId);
                          const needed =
                            demand.get(batch.skuId)! - (pickedBySku.get(batch.skuId) ?? 0);
                          return (
                            <div className="dock-pick" key={batch.batchId}>
                              <label title={batch.batchId}>
                                <input
                                  type="checkbox"
                                  checked={!!pick}
                                  disabled={!pick && needed <= 0}
                                  onChange={() =>
                                    onStagingQty(
                                      batch.batchId,
                                      pick ? 0 : Math.min(batch.quantity, needed),
                                    )
                                  }
                                />
                                {SKUS[batch.skuId].name} ×{batch.quantity}
                              </label>
                              {pick && (
                                <Quantity
                                  label={batch.batchId + '直发件数'}
                                  value={pick.quantity}
                                  max={batch.quantity}
                                  change={(qty) => onStagingQty(batch.batchId, qty)}
                                />
                              )}
                            </div>
                          );
                        })}
                      </fieldset>
                    )}

                    <button
                      type="button"
                      className={'fifo-toggle ' + (fifoOn ? 'active' : '')}
                      aria-pressed={fifoOn}
                      onClick={() => onToggleFifo(!fifoOn)}
                    >
                      ★ FIFO 推荐{fifoOn ? '已开' : '高亮'}
                    </button>
                    {capacityShort && (
                      <div className="clipboard-capacity-alert" role="alert">
                        ⚠ 叉车运力不足（需 {workload} 格，剩余 {remainingSlots}/{cap}{' '}
                        格）。请按方向键或直接点左侧「外租亭与市集」租车，或前往「B 仓协商窗」借车。
                      </div>
                    )}
                    {comparison && (
                      <BatchComparisonBar comparison={comparison} measured={complete} />
                    )}
                    {isBatch && selected.length >= 2 && !comparison && (
                      <small>在架库存不足，暂无法比较整波费用。</small>
                    )}
                  </section>
                )}
              </>
            ) : (
              <p className="clipboard-empty">
                {isBatch
                  ? '当前不足 2 张待发订单，请切回「按单摘果」'
                  : '今日开放工单已全部发运完成。'}
              </p>
            )}
          </>
        ) : (
          <section className="clipboard-card">
            <small>今日完好货收购价（点击左侧货箱查看批次售价）</small>
            <div className="clipboard-market-mini">
              <MarketBoard state={state} />
            </div>
          </section>
        )}

        {routes && (
          <section className="clipboard-card" aria-label="路线比较">
            <div className="clipboard-tabs routing-tabs">
              {(['return', 's-shape'] as const).map((policy) => (
                <button
                  type="button"
                  key={policy}
                  aria-pressed={routing === policy}
                  onClick={() => onRoutingChange(policy)}
                >
                  {policy === 'return' ? '折返 Return' : 'S型穿越'}
                </button>
              ))}
            </div>
            <small>
              折返 {routes.returnSteps} 步 · 穿越 {routes.sShapeSteps} 步 ·{' '}
              {routes.savedSteps === 0
                ? '步数相同'
                : `穿越${routes.savedSteps > 0 ? '少走' : '多走'} ${Math.abs(routes.savedSteps)} 步`}
            </small>
          </section>
        )}
        {/* 已选货位微调列表 */}
        <section className="clipboard-picks">
          <div className="split">
            <small>已选实景货箱（{picks.length} 格）</small>
            {(picks.length > 0 || stagingPicks.length > 0) && (
              <button type="button" className="text-link" onClick={onClearPicks}>
                清空重选
              </button>
            )}
          </div>
          {picks.length === 0 ? (
            <p className="clipboard-hint">
              {stagingPicks.length ? '本趟从月台直接装车。' : '点击左侧货架货箱可预览拣货路线。'}
            </p>
          ) : (
            <div className="pick-chip-list">
              {picks.map((p) => {
                const b = wh.slots[p.slotId].batch;
                if (!b) return null;
                return (
                  <div className="pick-chip" key={p.slotId}>
                    <span>
                      <b>{p.slotId}</b> {SKUS[b.skuId].name}
                      {!!b.humidityLossPercent && ` · 受潮折损 ${b.humidityLossPercent}%`}
                      {mode === 'market' && ` · ${money(batchMarketUnitPrice(state, b))}/件`}
                    </span>
                    <div className="pick-chip-actions">
                      <Quantity
                        label={p.slotId + '拣货数量'}
                        value={p.quantity}
                        max={b.quantity}
                        change={(q) => onChangePickQty(p.slotId, q)}
                      />
                      <button
                        type="button"
                        onClick={() => onRemovePick(p.slotId)}
                        aria-label={'移除 ' + p.slotId}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 路径与损益预览 */}
        {preview && (
          <section className={'clipboard-preview ' + (preview.ok ? 'ok' : 'bad')}>
            {preview.ok ? (
              <>
                <div>
                  往返 <b>{preview.tripSteps} 步</b> ·{' '}
                  {isBatch || preview.crossDockFee > 0
                    ? `搬运 ${money(outboundTravelFee(preview))} + 分拣 ${money(preview.sortingFee)} + 越库 ${money(preview.crossDockFee)} = ${money(preview.fee)}`
                    : `拣货费 ${money(preview.fee)}`}
                </div>
                <div>
                  预计营收 {money(preview.revenue)} · 净额 <b>{money(preview.net)}</b>
                  {mode !== 'market' && !preview.complete && ' · 尚未配齐'}
                </div>
                {preview.fifoViolations.map((s) => (
                  <div className="urgent" key={s}>
                    ⚠ FIFO 提醒：{SKUS[s].name} 有更早入库批次
                  </div>
                ))}
              </>
            ) : (
              <div className="urgent">{preview.error.message}</div>
            )}
          </section>
        )}
      </div>

      <footer className="clipboard-footer">
        <button
          type="button"
          className="primary dispatch-go-btn"
          disabled={!canDispatch}
          onClick={onDispatch}
        >
          {mode === 'market'
            ? '派叉车售出装车'
            : capacityShort
              ? '运力不足 · 请先租车或借车'
              : complete && !picks.length
                ? '月台直发装车'
                : isBatch
                  ? `派叉车波次发运 (${selected.length} 单)`
                  : complete
                    ? '派叉车发运'
                    : '配齐订单后即可发运'}
        </button>
        {mode !== 'market' && phase !== 'dispatch' && (
          <small className="clipboard-phase-tip">上午暗标开标后即可正式发运</small>
        )}
      </footer>
    </aside>
  );
}
