import { useMemo } from 'react';
import {
  createParkState,
  dispatchAction,
  orderRevenue,
  reportNetWorth,
  SKUS,
  type GameState,
  type ActionResult,
  type GameAction,
  type ParkDayLedger,
  type NeighborHelpRequest,
  type PerformanceReport,
} from '@storage/game-core';
import type { ParkGame } from './parkUi';
import { money } from './ui';

const percent = (n: number) =>
  n.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
const summaryFields = {
  revenue: '营业收入合计',
  purchaseSpend: '采购与基建支出',
  putawayFees: '上架与移库费',
  pickingFees: '拣货费',
  baseFee: '基础房租',
  chilledFees: '冷库电费',
  heavyFees: '重型架维护费',
  stagingFees: '月台滞留费',
  penalties: '订单违约金',
} as const;
const parkFields = {
  desiccantSpend: '生石灰支出',
  maintenanceFees: '家电除潮维护费',
  inspectionSpend: '质检费',
  supplierCompensation: '供应商退款与补偿',
  qualityPenalties: '客户质量索赔',
  workFees: '自备车作业费',
  idleFees: '自备车闲置费',
  publicRentalFees: '公共外租费',
  rentIncome: '借出叉车租金收入',
  neighborRentSpend: '借入叉车租金支出',
  spotSpend: '其中应急现货支出',
  eveningPurchaseSpend: '其中晚间订货支出',
  cooperationSavings: '协作节省',
} as const;

function trade(action: GameAction, request: NeighborHelpRequest | null, price: number) {
  if (action.type === 'NEGOTIATE_NEIGHBOR') {
    const p = action.payload;
    if (p.topic === 'borrow_forklift') return '向邻仓借车 · ' + money(price);
    return (
      (p.topic === 'buy_stock' ? '购入 ' + SKUS[p.skuId].name : '匀出鲜货 ' + p.slotId) +
      ' × ' +
      p.quantity +
      ' · 单价 ' +
      money(price)
    );
  }
  if (request?.topic === 'buy_stock')
    return (
      '向邻仓供货 ' +
      SKUS[request.skuId].name +
      ' × ' +
      request.quantity +
      ' · 总价 ' +
      money(price)
    );
  return '向邻仓借出叉车 · ' + money(price);
}
export interface Transaction {
  channel: '老单' | '急单' | '自由市场' | '邻仓往来';
  detail: string;
}
export function transactionRows(
  action: GameAction,
  result: Extract<ActionResult, { ok: true }>,
  request: NeighborHelpRequest | null,
) {
  const rows: Transaction[] = [];
  for (const event of result.events) {
    if (event.type === 'ORDER_FULFILLED')
      rows.push({
        channel: event.orderId.startsWith('rush-') ? '急单' : '老单',
        detail: event.orderId + ' · 收入 ' + money(event.revenue),
      });
    if (event.type === 'BATCH_ORDERS_FULFILLED') {
      const state = result.nextState;
      const contracts = state.warehouses[state.activeWarehouseId]!.orders;
      for (const id of event.orderIds) {
        const order = contracts.find((o) => o.id === id)!;
        rows.push({
          channel: id.startsWith('rush-') ? '急单' : '老单',
          detail: `${id} · 波次 #${state.version} · 收入 ${money(orderRevenue(order))}`,
        });
      }
    }
    if (event.type === 'MARKET_SALE')
      rows.push({ channel: '自由市场', detail: '买方自提 · 收入 ' + money(event.revenue) });
  }
  for (const event of result.parkEvents || []) {
    if (event.type === 'NEIGHBOR_DEAL')
      rows.push({ channel: '邻仓往来', detail: trade(action, request, event.price) });
  }
  return rows;
}
// 存档保存命令而非事件。查看历史时从同种子重放，按原成交事件列账。
export function useTransactions(state: ParkGame) {
  return useMemo(() => {
    const days = new Map<number, Transaction[]>();
    let current: GameState = createParkState(state.park.seed, {
      personality: state.park.neighbor.personality,
      legacyPurchasePricingThroughSeq: state.park.legacyPurchasePricingThroughSeq,
      legacyStatisticsThroughSeq: state.park.legacyStatisticsThroughSeq,
      legacyEconomyThroughSeq: state.park.legacyEconomyThroughSeq,
    });
    for (const { action, day } of state.actionLog) {
      const result = dispatchAction(current, action);
      if (!result.ok) throw new Error(result.error.code + ' · ' + result.error.message);
      const rows = transactionRows(action, result, current.park!.neighbor.activeRequest);
      if (rows.length) {
        const list = days.get(day);
        if (list) list.push(...rows);
        else days.set(day, rows);
      }
      current = result.nextState;
    }
    return days;
  }, [state]);
}
export function Bill({
  ledger: l,
  transactions,
}: {
  ledger: ParkDayLedger;
  transactions?: Transaction[];
}) {
  const s = l.summary;
  return (
    <article className="bill">
      <div className="bill-total">
        <span>第 {l.day} 天 · 期末现金</span>
        <strong>{money(s.closingCash)}</strong>
      </div>
      <h3>成交明细</h3>
      {(['老单', '急单', '自由市场', '邻仓往来'] as const).map((channel) => {
        const rows = transactions?.filter((r) => r.channel === channel);
        return (
          <div className="ledger-row" key={channel}>
            <b>{channel}</b>
            <span>
              {rows?.length ? rows.map((r, i) => <span key={i}>{r.detail}</span>) : '无成交'}
            </span>
          </div>
        );
      })}
      <dl>
        {Object.entries(summaryFields).map(([k, label]) => (
          <div key={k}>
            <dt>{label}</dt>
            <dd>{money(s[k as keyof typeof summaryFields])}</dd>
          </div>
        ))}
        {l.storageFees !== undefined && (
          <div>
            <dt>仓储保管费</dt>
            <dd>{money(l.storageFees)}</dd>
          </div>
        )}
        {Object.entries(parkFields).map(([k, label]) => (
          <div key={k}>
            <dt>{label}</dt>
            <dd>{money(l[k as keyof typeof parkFields])}</dd>
          </div>
        ))}
        <div>
          <dt>过期损耗</dt>
          <dd>
            {s.expiredUnits} 件 / {money(s.expiredValue)}
          </dd>
        </div>
        <div>
          <dt>货位利用率 / 作业里程</dt>
          <dd>
            {percent(s.slotUtilization)} / {s.totalSteps} 步
          </dd>
        </div>
        <div>
          <dt>到期履约</dt>
          <dd>
            {l.fulfilledDueOrders} / {l.dueOrders} 单
          </dd>
        </div>
        <div>
          <dt>安全合规 · 温控错放 / FEFO/FIFO 违规 SKU / 月台滞留</dt>
          <dd>
            {l.temperatureViolations} 次 / {s.fifoViolations} 次 / {l.stagingBatches} 批
          </dd>
        </div>
        <div>
          <dt>互容冲突 / 超湿受损货格</dt>
          <dd>
            {l.compatibilityViolations} 格 / {l.humidityViolations} 格
          </dd>
        </div>
        <div>
          <dt>期末净资产</dt>
          <dd>{money(l.netWorth)}</dd>
        </div>
      </dl>
    </article>
  );
}
export function Report({ report: r }: { report: PerformanceReport }) {
  const worth = reportNetWorth(r);
  const compliance = r.tripCompliance;
  const labels = {
    profitability: '净资产盈利 35%',
    service: '按期订单履约率 20%',
    efficiency: '储位效率 15%',
    inventory: '库存养护 15%',
    coordination: '运力协同 15%',
  };
  return (
    <section className="ticket">
      <h3>
        第 {r.fromDay}–{r.throughDay} 天 · 综合 {r.totalScore} 分
      </h3>
      <div className="score-grid">
        {Object.entries(r.scores).map(([k, v]) => (
          <div key={k}>
            <small>{labels[k as keyof typeof labels]}</small>
            <strong>{v}</strong>
            <meter min="0" max="100" value={v} />
          </div>
        ))}
      </div>
      <p>
        期初 {money(r.openingNetWorth)} · 期末 {money(r.closingNetWorth)} · 净资产
        {worth.change < 0 ? '减少' : '增加'} {money(Math.abs(worth.change))}
        {worth.relativeChange !== null && <> · 相对期初 {percent(worth.relativeChange)}</>}
      </p>
      <p>
        同 Seed 基准 AI {money(r.baselineNetWorth)} · 比基准
        {worth.baselineDifference < 0 ? '少' : '多'} {money(Math.abs(worth.baselineDifference))}
        {worth.baselineRatio !== null && <> · 玩家 / 基准 {percent(worth.baselineRatio)}</>}
      </p>
      <p>
        按趟 FEFO/FIFO 合规率：
        {!compliance ? (
          '旧报告未记录'
        ) : (
          <>
            {' '}
            {compliance.rate === null ? '无样本' : percent(compliance.rate)} · 违规{' '}
            {compliance.violatingTrips} / {compliance.trips} 趟 · 覆盖 {compliance.coveredDays} /{' '}
            {r.throughDay - r.fromDay + 1} 天
          </>
        )}
      </p>
    </section>
  );
}
