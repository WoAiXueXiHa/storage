import { useState, type ReactNode } from 'react';
import {
  calculateFleetFees,
  previewDuePenalties,
  analyzeEiqSlotting,
  FACILITY_UPGRADES,
  SKUS,
  type FacilityUpgradeId,
  evaluatePerformance,
  type PerformanceReport,
} from '@storage/game-core';
import { Bill, Report, useTransactions } from '../Ledger';
import { OrderCard, Procurement } from '../WorkPanel';
import { money } from '../ui';
import type { StationProps, ParkGame } from '../parkUi';

function PenaltyPreview({ state }: { state: ParkGame }) {
  const { rows, total } = previewDuePenalties(state.warehouses.player!.orders, state.day);
  return (
    <section className="ticket" aria-label="结账预览">
      <h3>结账预览 · 今日到期未发</h3>
      {rows.length ? (
        <ul>
          {rows.map(({ orderId, penalty }) => (
            <li key={orderId}>
              {orderId} · {money(penalty)}
            </li>
          ))}
        </ul>
      ) : (
        <p>今天没有到期未发的订单。</p>
      )}
      <strong>预计违约金 {money(total)}</strong>
      <p>仅预览违约金，尚未结账。仍可返回配货。</p>
    </section>
  );
}

function EveningBill({ state }: { state: ParkGame }) {
  const rows = useTransactions(state);
  return <Bill ledger={state.park.ledgers.player.at(-1)!} transactions={rows.get(state.day)} />;
}

function History({
  state,
  exportData,
}: {
  state: ParkGame;
  exportData: (r?: PerformanceReport) => void;
}) {
  const rows = useTransactions(state);
  const [report, setReport] = useState<PerformanceReport>();
  const { reports, ledgers } = state.park;
  return (
    <>
      <div className="form-line">
        <button
          type="button"
          className="primary"
          disabled={!ledgers.player.length}
          onClick={() => setReport(evaluatePerformance(state))}
        >
          查看当前阶段五维评估
        </button>
        <button type="button" onClick={() => exportData(report)}>
          导出实验 JSON
        </button>
      </div>
      {report && <Report report={report} />}
      <h3>14 天季报与 28 天滚动成绩单</h3>
      {reports.length ? (
        [...reports].reverse().map((r) => (
          <details key={r.throughDay}>
            <summary>
              第 {r.throughDay} 天 · {r.throughDay - r.fromDay + 1} 天成绩单 · {r.totalScore} 分
            </summary>
            <Report report={r} />
          </details>
        ))
      ) : (
        <p>首份季报将在第 14 天打烊后生成。</p>
      )}
      <h3>逐日流水账</h3>
      {ledgers.player.length ? (
        [...ledgers.player].reverse().map((l) => (
          <details key={l.day}>
            <summary>
              第 {l.day} 天 · 期末现金 {money(l.summary.closingCash)}
            </summary>
            <Bill ledger={l} transactions={rows.get(l.day)} />
          </details>
        ))
      ) : (
        <p>傍晚发车后可查看第一张流水账。</p>
      )}
    </>
  );
}

function Facilities({ state, act }: StationProps) {
  const { eq, en, rows, misplacedSlots, orderCount } = analyzeEiqSlotting(state);
  return (
    <section className="facility-desk">
      <h3>近 7 天订单 · {orderCount} 单</h3>
      <p>
        EQ 单均件数 <b>{eq.toFixed(2)}</b>　EN 单均品项 <b>{en.toFixed(2)}</b>
      </p>
      <table>
        <thead>
          <tr>
            <th>商品</th>
            <th>IK 含该品项的订单数</th>
            <th>IQ 件数</th>
            <th>频次排名分档</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.skuId}>
              <th scope="row">{SKUS[r.skuId].name}</th>
              <td>{r.ik}</td>
              <td>{r.iq}</td>
              <td>{r.grade}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>黄金位移库建议</h3>
      {misplacedSlots.length ? (
        <ul>
          {misplacedSlots.map((m) => (
            <li key={m.slotId}>
              <b>{m.slotId}</b> {SKUS[m.skuId].name} ·{' '}
              {m.reason === 'slow-front'
                ? 'C 类慢流货，建议腾出前排。'
                : 'A 类高频货，可前移至 ' + m.candidates.join('、') + '（占用格先腾空）。'}
            </li>
          ))}
        </ul>
      ) : (
        <p>当前没有前排或深位错配。</p>
      )}
      <h3>基建改造</h3>
      <div className="facility-cards">
        {(Object.keys(FACILITY_UPGRADES) as FacilityUpgradeId[]).map((facilityId) => {
          const spec = FACILITY_UPGRADES[facilityId],
            owned = state.park.upgrades.player.includes(facilityId);
          const locked = state.park.phase === 'bidding',
            poor = state.warehouses.player!.cash < spec.cost;
          return (
            <article className="ticket" key={facilityId}>
              <strong>{spec.name}</strong>
              <p>{spec.effect}</p>
              <button
                type="button"
                disabled={owned || locked || poor}
                onClick={() => act({ type: 'UPGRADE_FACILITY', payload: { facilityId } })}
              >
                {money(spec.cost)} ·{' '}
                {owned ? '已改造' : locked ? '暗标中' : poor ? '余额不足' : '改造'}
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export function OfficeDeskModal({
  state,
  act,
  initialTab,
  saveControls,
  exportData,
  openDispatch,
}: StationProps & {
  initialTab: number;
  saveControls: ReactNode;
  exportData: (r?: PerformanceReport) => void;
  openDispatch: () => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const phase = state.park.phase;
  const fees = calculateFleetFees(state.park.fleets.player);
  const orders = state.warehouses.player!.orders.filter(
    (o) => o.status === 'open' || o.createdDay === state.day || o.dueDay === state.day,
  );

  return (
    <>
      <nav className="tabbar desk-tabs">
        {['工单与结账', '提前期订货', '账本与季评', '存档与开局', '基建改造与 EIQ'].map(
          (label, i) => (
            <button type="button" key={label} aria-pressed={i === tab} onClick={() => setTab(i)}>
              {label}
            </button>
          ),
        )}
      </nav>
      {tab === 0 && (
        <>
          {phase === 'evening' && (
            <>
              <h3>当日结账流水</h3>
              <div className="form-line">
                <button type="button" onClick={() => setTab(1)}>
                  晚间订货
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => act({ type: 'SLEEP_NEXT_DAY', payload: {} })}
                >
                  关门打烊，进入第 {state.day + 1} 天
                </button>
              </div>
              <EveningBill state={state} />
            </>
          )}
          <h3>第 {state.day} 天工单</h3>
          <div className="order-list">
            {orders.map((o) => (
              <OrderCard order={o} key={o.id} />
            ))}
          </div>
          <p>
            叉车成本预估 · 作业 {fees.workingOwned} 台 {money(fees.workFees)} · 闲置{' '}
            {fees.idleOwned} 台 {money(fees.idleFees)} · 外租 {money(fees.publicRentalFees)}
          </p>
          {phase === 'dispatch' && <PenaltyPreview state={state} />}
          {phase === 'dispatch' && (
            <div className="form-line">
              <button type="button" onClick={openDispatch}>
                回货架实景拣货
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => act({ type: 'SETTLE_EVENING', payload: {} })}
              >
                傍晚发车结账
              </button>
            </div>
          )}
        </>
      )}
      {tab === 1 && <Procurement state={state} act={act} />}
      {tab === 2 && <History state={state} exportData={exportData} />}
      {tab === 3 && saveControls}
      {tab === 4 && <Facilities state={state} act={act} />}
    </>
  );
}
