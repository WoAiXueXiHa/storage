import { useState } from 'react';
import { availableCapacitySlots, PARK_ECONOMY as E } from '@storage/game-core';
import type { StationProps } from '../parkUi';
import { Procurement, MarketBoard } from '../WorkPanel';
import { money, Quantity } from '../ui';

export function RentalMarketModal({
  state,
  act,
  openMarketDispatch,
}: StationProps & { openMarketDispatch: () => void }) {
  const [tab, setTab] = useState(0);
  const [count, setCount] = useState(1);
  const fleet = state.park.fleets.player;
  const phase = state.park.phase;

  return (
    <>
      <nav className="tabbar">
        {['公共外租车', '门口应急现货', '自由市场出货'].map((s, i) => (
          <button type="button" key={s} aria-pressed={tab === i} onClick={() => setTab(i)}>
            {s}
          </button>
        ))}
      </nav>
      {tab === 0 && (
        <>
          <article className="ticket">
            <h3>公共外租叉车 · {money(E.publicRentalFee)} / 台</h3>
            <p>
              每台 {E.slotsPerForklift} 格 · 自备在场{' '}
              {(fleet.ownedCount - fleet.lentToNeighbor) * E.slotsPerForklift} 格 · 外租{' '}
              {fleet.publicRented * E.slotsPerForklift} 格 · 借入{' '}
              {fleet.borrowedFromNeighbor * E.slotsPerForklift} 格
            </p>
            <p>
              今日已用 {fleet.usedWorkloadSlots} / {availableCapacitySlots(fleet)} 格
            </p>
          </article>
          <div className="form-line">
            <label>
              租用台数 <Quantity label="租用台数" value={count} change={setCount} />
            </label>
            <button
              type="button"
              className="primary"
              disabled={phase !== 'dispatch'}
              onClick={() => act({ type: 'RENT_PUBLIC_FORKLIFT', payload: { count } })}
            >
              租用叉车
            </button>
            {phase !== 'dispatch' && <small>开标后开始出租</small>}
          </div>
        </>
      )}
      {tab === 1 && <Procurement state={state} act={act} spot />}
      {tab === 2 && (
        <>
          <MarketBoard state={state} />
          <div className="ticket">
            <h3>实景货架直接售卖</h3>
            <p>不用在弹窗里翻表格，直接返回园区点击要清仓的实景货箱，即可派叉车装车卖给市集。</p>
            {phase === 'morning' || phase === 'dispatch' ? (
              <button type="button" className="primary" onClick={openMarketDispatch}>
                去实景货架选货卖给市集
              </button>
            ) : (
              <p>早班与白天可向市集出货。</p>
            )}
          </div>
        </>
      )}
    </>
  );
}
