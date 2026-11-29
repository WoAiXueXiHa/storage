import { SKUS, type DaySummary, type InventoryBatch } from '@storage/game-core';
import { money } from './ui';

const percent = (n: number) =>
  n.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
const amounts = {
  revenue: '营业收入',
  purchaseSpend: '采购支出',
  putawayFees: '上架费',
  pickingFees: '拣货费',
  baseFee: '基础房租',
  chilledFees: '冷库电费',
  heavyFees: '重型架维护费',
  stagingFees: '月台滞留费',
  penalties: '订单违约金',
} as const;
export function Bill({
  summary: s,
  arrivals,
}: {
  summary: DaySummary;
  arrivals?: InventoryBatch[];
}) {
  return (
    <div className="bill">
      <div className="bill-total">
        <span>第 {s.day} 天 · 期末现金</span>
        <strong>{money(s.closingCash)}</strong>
      </div>
      <dl>
        {(Object.keys(amounts) as (keyof typeof amounts)[]).map((key) => (
          <div key={key}>
            <dt>{amounts[key]}</dt>
            <dd>
              {key === 'revenue' ? '+' : '−'}
              {money(s[key])}
            </dd>
          </div>
        ))}
        <div>
          <dt>过期损耗（件数 / 货值）</dt>
          <dd>
            {s.expiredUnits} 件 / {money(s.expiredValue)}
          </dd>
        </div>
        <div>
          <dt>行走总步数</dt>
          <dd>{s.totalSteps} 步</dd>
        </div>
        <div>
          <dt>FIFO 违规</dt>
          <dd>{s.fifoViolations} 次</dd>
        </div>
        <div>
          <dt>货位利用率</dt>
          <dd>{percent(s.slotUtilization)}</dd>
        </div>
      </dl>
      {arrivals && (
        <>
          <h3>次日到货清单</h3>
          {arrivals.length ? (
            <ul className="lines">
              {arrivals.map((b) => (
                <li key={b.batchId}>
                  {SKUS[b.skuId].name} × {b.quantity}
                  <small>{b.batchId}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty-note">次日无采购到货。</p>
          )}
        </>
      )}
    </div>
  );
}
export function History({ summaries }: { summaries: DaySummary[] }) {
  if (!summaries.length) return <p className="empty-note">第一张账单会在日终结算后生成。</p>;
  return (
    <>
      <table className="history">
        <thead>
          <tr>
            <th>营业日</th>
            <th>营收</th>
            <th>步数</th>
            <th>期末现金</th>
          </tr>
        </thead>
        <tbody>
          {summaries.map((s) => (
            <tr key={s.day}>
              <td>第 {s.day} 天</td>
              <td>{money(s.revenue)}</td>
              <td>{s.totalSteps}</td>
              <td>{money(s.closingCash)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {summaries.map((s) => (
        <details key={s.day}>
          <summary>第 {s.day} 天收支明细</summary>
          <Bill summary={s} />
        </details>
      ))}
    </>
  );
}
