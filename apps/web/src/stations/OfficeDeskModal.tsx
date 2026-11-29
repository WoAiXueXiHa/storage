import { useState, type ReactNode } from 'react';
import {
  calculateFleetFees,
  evaluatePerformance,
  type PerformanceReport,
} from '@storage/game-core';
import { Bill, Report, useTransactions } from '../Ledger';
import { OrderCard, Procurement } from '../WorkPanel';
import { money } from '../ui';
import type { StationProps, ParkGame } from '../parkUi';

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
      <nav className="tabbar">
        {['今日工单与结账', '提前期订货', '历史账本与季评', '存档与新开一局'].map((label, i) => (
          <button type="button" key={label} aria-pressed={i === tab} onClick={() => setTab(i)}>
            {label}
          </button>
        ))}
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
    </>
  );
}
