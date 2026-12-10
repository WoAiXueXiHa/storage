import { useState } from 'react';
import {
  SKUS,
  SKU_IDS,
  orderPenalty,
  orderRevenue,
  calculateOrderWorkload,
  marketSaleTrends,
  purchaseQuote,
  type CustomerOrder,
  type SkuId,
} from '@storage/game-core';
import { art, type StationProps, type ParkGame } from './parkUi';
import { Quantity, money, trends } from './ui';
import { CourseLab } from './CourseLab';

export function OrderCard({
  order: o,
  selected,
  choose,
}: {
  order: CustomerOrder;
  selected?: boolean;
  choose?: () => void;
}) {
  const rush = o.id.startsWith('rush-');
  const mergedItems = new Map<SkuId, number>();
  for (const item of o.items) {
    mergedItems.set(item.skuId, (mergedItems.get(item.skuId) ?? 0) + item.quantity);
  }
  const content = (
    <>
      <span className="split">
        <strong>
          {rush ? '中标急单' : '老客户订单'} · {o.id}
        </strong>
        <b>{calculateOrderWorkload(o.items, rush)} 格</b>
      </span>
      <span>
        {[...mergedItems.entries()]
          .map(([skuId, quantity]) => SKUS[skuId].name + ' × ' + quantity)
          .join('、')}
      </span>
      <small>
        第 {o.dueDay} 天到期 ·{' '}
        {{ open: '待发运', fulfilled: '已履约', expired: '已违约' }[o.status]}
      </small>
      <span className="split order-total">
        营收 {money(orderRevenue(o))}
        <small>违约金 {money(orderPenalty(o))}</small>
      </span>
    </>
  );
  return choose ? (
    <button className="order-card" aria-pressed={selected} onClick={choose}>
      {content}
    </button>
  ) : (
    <article className="order-card">{content}</article>
  );
}
export function MarketBoard({ state }: { state: ParkGame }) {
  const saleTrends = marketSaleTrends(state);
  return (
    <div className="market-board">
      {SKU_IDS.map((id) => {
        const q = state.market[id],
          standard = purchaseQuote(state, id, 'BUY_STANDARD');
        return (
          <article className="quote" key={id}>
            <img src={art('sku-' + id)} alt="" />
            <h3>{SKUS[id].name}</h3>
            <div>
              {standard.priceDay === state.day ? '今日进价' : '明日进价'}{' '}
              <b>
                {money(standard.unitCost)} {trends[q.trend]}
              </b>
            </div>
            <div>
              现货 <b>{money(q.spotPrice)}</b>
            </div>
            <div>
              收购{' '}
              <b>
                {money(q.marketPrice)} {trends[saleTrends[id]]}
              </b>
            </div>
          </article>
        );
      })}
    </div>
  );
}
export function Procurement({ state, act, spot = false }: StationProps & { spot?: boolean }) {
  const [skuId, setSku] = useState<SkuId>('drink'),
    [quantity, setQty] = useState(1);
  const transit = [...state.warehouses.player!.inTransit].sort(
    (a, b) => a.arrivalDay - b.arrivalDay,
  );
  const allowed = spot ? state.park.phase === 'dispatch' : state.park.phase !== 'bidding';
  return (
    <>
      <div className="market-board">
        {SKU_IDS.map((id) => {
          const sku = SKUS[id],
            quote = purchaseQuote(state, id, spot ? 'BUY_SPOT' : 'BUY_STANDARD');
          return (
            <button
              key={id}
              className="quote"
              aria-pressed={id === skuId}
              onClick={() => setSku(id)}
            >
              <img src={art('sku-' + id)} alt="" />
              <strong>{sku.name}</strong>
              <span>
                {spot ? '应急现货' : quote.priceDay === state.day ? '今日进价' : '明日进价'}{' '}
                {money(quote.unitCost)} {!spot && trends[state.market[id].trend]}
              </span>
              <small>{spot ? '现买即到月台' : sku.leadTimeDays + ' 天到货'}</small>
            </button>
          );
        })}
      </div>
      <div className="form-line">
        <label>
          {SKUS[skuId].name} · 数量 <Quantity label="采购数量" value={quantity} change={setQty} />
        </label>
        <button
          className="primary"
          disabled={!allowed}
          onClick={() =>
            act({ type: spot ? 'BUY_SPOT' : 'BUY_STANDARD', payload: { skuId, quantity } })
          }
        >
          {spot ? '购买应急现货' : '提交标准订货'}
        </button>
        {!allowed && (
          <small>
            {spot ? '白天发运时可购买现货' : '上午暗标期间暂停订货，开标后或晚间均可订货'}
          </small>
        )}
      </div>
      {!spot && state.park.phase === 'evening' && (
        <CourseLab warehouse={state.warehouses.player!} skuId={skuId} fill={setQty} />
      )}
      {!spot && (
        <>
          <h3>在途到货日历</h3>
          {transit.length ? (
            <ul className="lines">
              {transit.map((p) => (
                <li key={p.id}>
                  <b>第 {p.arrivalDay} 天</b>
                  {SKUS[p.skuId].name} × {p.quantity}
                  <small>第 {p.orderedDay} 天下单</small>
                </li>
              ))}
            </ul>
          ) : (
            <p>暂无在途采购。</p>
          )}
        </>
      )}
    </>
  );
}
