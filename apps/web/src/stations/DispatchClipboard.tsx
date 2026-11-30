import {
  SKUS,
  availableCapacitySlots,
  calculateOrderWorkload,
  orderPenalty,
  orderRevenue,
  previewOutbound,
  type CustomerOrder,
  type OutboundAction,
  type Pick,
  type SkuId,
} from '@storage/game-core';
import type { ParkGame } from '../parkUi';
import { Quantity, money } from '../ui';
import { MarketBoard } from '../WorkPanel';

export interface DispatchClipboardProps {
  state: ParkGame;
  mode: 'order' | 'market';
  onModeChange: (mode: 'order' | 'market') => void;
  orders: readonly CustomerOrder[];
  selectedOrder: CustomerOrder | undefined;
  onSelectOrder: (orderId: string) => void;
  fifoOn: boolean;
  onToggleFifo: (on: boolean) => void;
  picks: readonly Pick[];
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
  onSelectOrder,
  fifoOn,
  onToggleFifo,
  picks,
  onChangePickQty,
  onRemovePick,
  onClearPicks,
  onDispatch,
  onClose,
}: DispatchClipboardProps) {
  const wh = state.warehouses.player!;
  const phase = state.park.phase;
  const fleet = state.park.fleets.player;
  const cap = availableCapacitySlots(fleet);
  const remainingSlots = cap - fleet.usedWorkloadSlots;
  const orderWorkload = selectedOrder
    ? calculateOrderWorkload(selectedOrder.items, selectedOrder.id.startsWith('rush-'))
    : 0;
  const capacityShort = mode === 'order' && !!selectedOrder && remainingSlots < orderWorkload;
  const orderCanDispatch = phase === 'dispatch' && !!selectedOrder;
  const marketCanSell = phase === 'morning' || phase === 'dispatch';

  const action: OutboundAction | null =
    mode === 'market'
      ? { type: 'SELL_TO_MARKET', actionId: 'preview', payload: { picks: [...picks] } }
      : selectedOrder
        ? {
            type: 'FULFILL_ORDER',
            actionId: 'preview',
            payload: { orderId: selectedOrder.id, picks: [...picks] },
          }
        : null;

  const preview = action && picks.length > 0 ? previewOutbound(state, action, 'draft') : null;

  // 统计每个 SKU 已拣选件数
  const pickedBySku = new Map<SkuId, number>();
  for (const p of picks) {
    const skuId = wh.slots[p.slotId].batch?.skuId;
    if (skuId) pickedBySku.set(skuId, (pickedBySku.get(skuId) ?? 0) + p.quantity);
  }

  // 按 skuId 合并聚合需求（如中标急单因整元余数拆行时避免 React key 重复）
  const mergedDemand = new Map<SkuId, number>();
  if (selectedOrder) {
    for (const item of selectedOrder.items) {
      mergedDemand.set(item.skuId, (mergedDemand.get(item.skuId) ?? 0) + item.quantity);
    }
  }

  return (
    <aside className="clipboard-panel" aria-label="实景拣货工单夹板">
      <div className="clipboard-clip" aria-hidden="true" />
      <header className="clipboard-header">
        <div>
          <strong>{mode === 'market' ? '自由市场实景出货' : '按单实景拣货'}</strong>
          <small>直接点击左侧货架货箱加入路线</small>
        </div>
        <button type="button" className="icon-close" onClick={onClose} aria-label="收起工单夹板">
          ×
        </button>
      </header>

      <div className="clipboard-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'order'}
          aria-pressed={mode === 'order'}
          onClick={() => onModeChange('order')}
        >
          客户工单 ({orders.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'market'}
          aria-pressed={mode === 'market'}
          onClick={() => onModeChange('market')}
        >
          自由市场
        </button>
      </div>

      <div className="clipboard-body">
        {mode === 'order' ? (
          <>
            {orders.length > 0 ? (
              <>
                <div className="clipboard-order-pills">
                  {orders.map((o, idx) => {
                    const rush = o.id.startsWith('rush-');
                    const active = o.id === selectedOrder?.id;
                    return (
                      <button
                        key={o.id}
                        type="button"
                        className={'order-pill ' + (active ? 'active' : '')}
                        aria-pressed={active}
                        title={o.id}
                        onClick={() => onSelectOrder(o.id)}
                      >
                        <span className="order-pill-name">
                          {rush ? '急单' : `老客 #${idx + 1}`}
                        </span>
                        <small>{money(orderRevenue(o))}</small>
                      </button>
                    );
                  })}
                </div>

                {selectedOrder && (
                  <section className="clipboard-card" key={selectedOrder.id}>
                    <div className="split">
                      <strong className="no-wrap">
                        {selectedOrder.id.startsWith('rush-') ? '中标急单' : '老客户订单'}
                      </strong>
                      <span className="tag-chip">
                        {calculateOrderWorkload(
                          selectedOrder.items,
                          selectedOrder.id.startsWith('rush-'),
                        )}{' '}
                        格运力
                      </span>
                    </div>
                    <small>
                      单号 {selectedOrder.id} · 营收 {money(orderRevenue(selectedOrder))} · 第{' '}
                      {selectedOrder.dueDay} 天到期 · 违约金 {money(orderPenalty(selectedOrder))}
                    </small>

                    <ul className="demand-checklist">
                      {[...mergedDemand.entries()].map(([skuId, requiredQty]) => {
                        const got = pickedBySku.get(skuId) ?? 0;
                        const done = got >= requiredQty;
                        return (
                          <li key={skuId} className={done ? 'done' : ''}>
                            <span>{done ? '☑' : '☐'}</span>
                            <span>{SKUS[skuId].name}</span>
                            <b>
                              {got}/{requiredQty}
                            </b>
                          </li>
                        );
                      })}
                    </ul>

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
                        ⚠ 今日叉车班次已满（本单需 {orderWorkload} 格，剩余 {remainingSlots}/{cap}{' '}
                        格）。请按方向键或直接点左侧「外租亭与市集」租车，或前往「B 仓协商窗」借车。
                      </div>
                    )}
                  </section>
                )}
              </>
            ) : (
              <p className="clipboard-empty">今日开放工单已全部发运完成。</p>
            )}
          </>
        ) : (
          <section className="clipboard-card">
            <small>今日市集收购价（点击左侧任意货箱加入装车）</small>
            <div className="clipboard-market-mini">
              <MarketBoard state={state} />
            </div>
          </section>
        )}

        {/* 已选货位微调列表 */}
        <section className="clipboard-picks">
          <div className="split">
            <small>已选实景货箱（{picks.length} 格）</small>
            {picks.length > 0 && (
              <button type="button" className="text-link" onClick={onClearPicks}>
                清空重选
              </button>
            )}
          </div>
          {picks.length === 0 ? (
            <p className="clipboard-hint">
              请直接点击左侧货架上亮起的货箱，系统会在地面画出 Return Routing 虚线路线。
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
                  往返 <b>{preview.tripSteps} 步</b> · 拣货费 {money(preview.fee)}
                </div>
                <div>
                  预计营收 {money(preview.revenue)} · 净额 <b>{money(preview.net)}</b>
                  {mode === 'order' && !preview.complete && ' · 尚未配齐'}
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
          disabled={
            picks.length === 0 ||
            (mode === 'order'
              ? !orderCanDispatch || capacityShort || !preview?.ok || !preview.complete
              : !marketCanSell) ||
            (preview !== null && !preview.ok)
          }
          onClick={onDispatch}
        >
          {mode === 'market'
            ? '派叉车售出装车'
            : capacityShort
              ? '运力不足 · 请先租车或借车'
              : preview?.ok && preview.complete
                ? '派叉车发运'
                : '配齐订单后即可发运'}
        </button>
        {mode === 'order' && phase !== 'dispatch' && (
          <small className="clipboard-phase-tip">上午暗标开标后即可正式发运</small>
        )}
      </footer>
    </aside>
  );
}
