import { useState } from 'react';
import {
  SKUS,
  SKU_IDS,
  orderRevenue,
  orderPenalty,
  marketSaleTrends,
  type CustomerOrder,
  type GameState,
  type Pick,
  type PurchaseAction,
  type SkuId,
  type SlotId,
  type WarehouseState,
} from '@storage/game-core';
import { Art, Icon, Quantity, money, trends, zones } from './ui';

const tabs = { buy: '采购进货', order: '客户订单', market: '自由市场出货' };
export type Tab = keyof typeof tabs;

function Procurement({
  state,
  warehouse,
  buy,
}: {
  state: GameState;
  warehouse: WarehouseState;
  buy: (type: PurchaseAction['type'], sku: SkuId, qty: number) => void;
}) {
  const [active, setActive] = useState<SkuId>('drink');
  const [qty, setQty] = useState(1);
  const transit = [...warehouse.inTransit].sort((a, b) => a.arrivalDay - b.arrivalDay);
  return (
    <>
      <div className="section-label">
        <h3>进货目录</h3>
        <span>{SKU_IDS.length} 种商品</span>
      </div>
      <div className="catalog">
        {SKU_IDS.map((id) => {
          const sku = SKUS[id],
            quote = state.market[id];
          return (
            <div key={id} className={'catalog-row ' + (active === id ? 'active' : '')}>
              <button
                className="product"
                aria-expanded={active === id}
                onClick={() => {
                  setActive(id);
                  setQty(1);
                }}
              >
                <span className={'swatch ' + sku.storageClass}>
                  <Art kind={id} />
                </span>
                <span className="product-details">
                  <strong>{sku.name}</strong>
                  <small>
                    {zones[sku.storageClass]} · {sku.leadTimeDays} 天达
                  </small>
                </span>
                <span className="product-price">
                  <b>
                    {money(quote.purchasePrice)} <i title="明日进价趋势">{trends[quote.trend]}</i>
                  </b>
                  <small>今日进价</small>
                </span>
              </button>
              <div className="secondary-prices">
                <span>应急 {money(quote.spotPrice)}</span>
                <span>收购 {money(quote.marketPrice)}</span>
              </div>
              {active === id && (
                <div className="buy-actions">
                  <label>
                    数量 <Quantity label={sku.name + '采购数量'} value={qty} change={setQty} />
                  </label>
                  <button className="primary" onClick={() => buy('BUY_STANDARD', id, qty)}>
                    标准订货（{sku.leadTimeDays}天达）
                  </button>
                  <button className="spot" onClick={() => buy('BUY_SPOT', id, qty)}>
                    应急现货（即刻到月台）
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="section-label">
        <h3>在途采购</h3>
        <span>{transit.length} 笔</span>
      </div>
      {transit.length ? (
        <ul className="lines">
          {transit.map((o) => (
            <li key={o.id}>
              <span>
                {SKUS[o.skuId].name} × {o.quantity}
              </span>
              <small>
                第 {o.arrivalDay} 天 · 还差 {o.arrivalDay - state.day} 天
              </small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty-note">暂无在途采购</p>
      )}
    </>
  );
}

interface PanelProps {
  tab: Tab;
  switchTab: (tab: Tab) => void;
  state: GameState;
  warehouse: WarehouseState;
  order: CustomerOrder | undefined;
  selectOrder: (id: string) => void;
  picks: Pick[];
  edit: (id: SlotId, qty: number) => void;
  remove: (id: SlotId) => void;
  ready: boolean;
  confirm: () => void;
  buy: (type: PurchaseAction['type'], skuId: SkuId, qty: number) => void;
}
export function WorkPanel({
  tab,
  switchTab,
  state,
  warehouse,
  order,
  selectOrder,
  picks,
  edit,
  remove,
  ready,
  confirm,
  buy,
}: PanelProps) {
  const open = warehouse.orders.filter((o) => o.status === 'open');
  const saleTrends = marketSaleTrends(state);
  const pickedQty = (sku: SkuId) =>
    picks.reduce(
      (sum, p) => sum + (warehouse.slots[p.slotId].batch?.skuId === sku ? p.quantity : 0),
      0,
    );
  return (
    <aside className="panel work-panel">
      <div className="panel-title">
        <Icon name="cart" />
        <h2>作业面板</h2>
      </div>
      <nav className="tabs" aria-label="作业类型">
        {(Object.keys(tabs) as Tab[]).map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => switchTab(t)}>
            {tabs[t]}
          </button>
        ))}
      </nav>
      <div className="work-scroll">
        {tab === 'buy' && <Procurement state={state} warehouse={warehouse} buy={buy} />}
        {tab === 'order' && (
          <>
            <div className="section-label">
              <h3>待履约订单</h3>
              <span>{open.length} 单</span>
            </div>
            {open.map((o) => (
              <button
                className={'order-card ' + (order?.id === o.id ? 'active' : '')}
                key={o.id}
                onClick={() => selectOrder(o.id)}
              >
                <span className="split">
                  <strong>{o.id}</strong>
                  <small className={o.dueDay === state.day ? 'urgent' : ''}>
                    {o.dueDay === state.day ? '今日急单' : '明日到期'}
                  </small>
                </span>
                {o.items.map((item) => (
                  <span className="split" key={item.skuId}>
                    {SKUS[item.skuId].name}
                    <b>
                      {o.id === order?.id ? (pickedQty(item.skuId) || 0) + ' / ' : '× '}
                      {item.quantity}
                    </b>
                  </span>
                ))}
                <span className="split order-total">
                  营收 {money(orderRevenue(o))}
                  <small>违约金 {money(orderPenalty(o))}</small>
                </span>
              </button>
            ))}
            {!open.length && <p className="empty-note">今日订单已全部处理。</p>}
          </>
        )}
        {tab === 'market' && (
          <>
            <div className="section-label">
              <h3>市场收购价</h3>
              <span>今日 / 明日趋势</span>
            </div>
            <ul className="market-list">
              {SKU_IDS.map((id) => (
                <li key={id}>
                  <Art kind={id} />
                  <strong>{SKUS[id].name}</strong>
                  <b>
                    {money(state.market[id].marketPrice)} <i>{trends[saleTrends[id]]}</i>
                  </b>
                </li>
              ))}
            </ul>
          </>
        )}
        {(tab === 'market' || (tab === 'order' && order)) && (
          <>
            <div className="section-label">
              <h3>{tab === 'order' ? '按单配货' : '待售清单'}</h3>
              <span>{picks.length} 个货位</span>
            </div>
            {!picks.length && <p className="empty-note">点击仓库图上的在架批次开始拣货。</p>}
            {picks.map((p) => {
              const batch = warehouse.slots[p.slotId].batch!;
              return (
                <div key={p.slotId} className="pick-line">
                  <span>
                    <strong>{SKUS[batch.skuId].name}</strong>
                    <small>
                      {p.slotId} · 在架 {batch.quantity}
                    </small>
                  </span>
                  <Quantity
                    label={p.slotId + '拣货数量'}
                    value={p.quantity}
                    change={(q) => edit(p.slotId, q)}
                  />
                  <button aria-label={'移除 ' + p.slotId} onClick={() => remove(p.slotId)}>
                    移除
                  </button>
                </div>
              );
            })}
            <button className="primary full" disabled={!ready} onClick={confirm}>
              {tab === 'order' ? '确认按单出库' : '确认卖给市场'} <Icon name="arrow" />
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
