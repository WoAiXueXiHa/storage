import { useEffect, useRef, useState } from 'react';
import {
  LAYOUT,
  SKUS,
  createInitialState,
  dispatchAction,
  dailySpend,
  previewPutaway,
  previewOutbound,
  type DaySummary,
  type DomainEvent,
  type GameAction,
  type InventoryBatch,
  type PutawayPreview,
  type OutboundAction,
  type Pick,
  type SlotId,
} from '@storage/game-core';
import {
  LocalStorageAdapter,
  type SaveFile,
  type StorageAdapter,
} from './persistence/storageAdapter';
import { Art, Dialog, Icon, money, warningText } from './ui';
import { WorkPanel, type Tab } from './WorkPanel';
import { Warehouse } from './Warehouse';
import { Bill, History } from './Ledger';

const storage: StorageAdapter = new LocalStorageAdapter();
function newFile(): SaveFile {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
  return { formatVersion: 1, seed, state: createInitialState(seed) };
}
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
function exportFile(file: SaveFile) {
  const url = URL.createObjectURL(
    new Blob([storage.exportJson(file)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `禾仓-第${file.state.day}天-v${file.state.version}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function ImportFile({ read }: { read: (file: File) => void }) {
  return (
    <label className="file-input">
      选择 JSON 存档
      <input
        type="file"
        accept=".json,application/json"
        onChange={(e) => {
          const source = e.currentTarget.files?.[0];
          if (source) read(source);
          e.currentTarget.value = '';
        }}
      />
    </label>
  );
}
function describeEvent(event: DomainEvent): string {
  switch (event.type) {
    case 'PURCHASE_PLACED':
      return `已订购 ${SKUS[event.purchase.skuId].name} ×${event.purchase.quantity}，单价 ${money(event.purchase.unitCost)}，第 ${event.purchase.arrivalDay} 天到货`;
    case 'BATCH_RECEIVED':
      return `${SKUS[event.batch.skuId].name} ×${event.batch.quantity} 已到月台，单价 ${money(event.batch.unitCost)}`;
    case 'PUTAWAY_COMPLETED':
      return `${event.slotId} 已上架 ${event.quantity} 件，往返 ${event.steps} 步，上架费 ${money(event.fee)}`;
    case 'WARN_CHILLED_MISPLACED':
    case 'WARN_RACK_COST_SUBOPTIMAL':
      return warningText[event.type];
    case 'FIFO_VIOLATION':
      return `FIFO 提醒：${SKUS[event.skuId].name} 有更早应出库的批次`;
    case 'ORDER_FULFILLED':
    case 'MARKET_SALE':
      return `已出库，收入 ${money(event.revenue)}，拣货 ${event.tripSteps} 步，费用 ${money(event.fee)}`;
    case 'DAY_ENDED':
      return `第 ${event.summary.day} 天已结算，期末现金 ${money(event.summary.closingCash)}`;
  }
}

export function App() {
  const [initial, setInitial] = useState<SaveFile | null>(null);
  const [problem, setProblem] = useState('');
  const [saveIssue, setSaveIssue] = useState('');
  const [replacing, setReplacing] = useState(false);
  useEffect(() => {
    async function start() {
      try {
        const saved = await storage.load();
        if (saved) {
          setInitial(saved);
          return;
        }
        const fresh = newFile();
        try {
          await storage.save(fresh);
        } catch (error) {
          setSaveIssue('自动存档失败 · ' + errorMessage(error));
        }
        setInitial(fresh);
      } catch (error) {
        setProblem(errorMessage(error));
      }
    }
    void start();
  }, []);
  if (initial) return <Game initial={initial} initialSaveIssue={saveIssue} />;
  async function recover(source?: File) {
    try {
      if (source) setInitial(await storage.importJson(await source.text()));
      else {
        const fresh = newFile();
        await storage.save(fresh);
        setInitial(fresh);
      }
    } catch (error) {
      setProblem(errorMessage(error));
    }
    setReplacing(false);
  }
  return (
    <main className="recovery panel">
      <Art kind="crate" />
      <h1>禾仓作业所</h1>
      {problem ? (
        <>
          <h2>存档读取失败</h2>
          <p role="alert">{problem}</p>
          <ImportFile read={recover} />
          <button onClick={() => setReplacing(true)}>新开一局</button>
          {replacing && (
            <Dialog title="替换本地存档？" close={() => setReplacing(false)}>
              <p>新仓库将覆盖当前存档。</p>
              <button onClick={() => recover()}>确认新开一局</button>
            </Dialog>
          )}
        </>
      ) : (
        <p>正在读取仓库…</p>
      )}
    </main>
  );
}

type Modal = 'bill' | 'history' | 'save' | 'new' | null;
function Game({ initial, initialSaveIssue }: { initial: SaveFile; initialSaveIssue: string }) {
  const [file, setFile] = useState(initial);
  const [tab, setTab] = useState<Tab>('buy');
  const [batchId, setBatchId] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [target, hover] = useState<SlotId | null>(null);
  const [lastPut, setLastPut] = useState<{ slotId: SlotId; preview: PutawayPreview } | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [modal, setModal] = useState<Modal>(null);
  const [bill, setBill] = useState<{ summary: DaySummary; arrivals: InventoryBatch[] } | null>(
    null,
  );
  const [receipt, setReceipt] = useState({
    text: '仓库已就绪。选择月台批次上架，或前往作业面板接单。',
    bad: false,
  });
  const [saveIssue, setSaveIssue] = useState(initialSaveIssue);
  const [dialogError, setDialogError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const state = file.state,
    wh = state.warehouses[state.activeWarehouseId]!;
  const batch = wh.staging.find((b) => b.batchId === batchId);
  const order = wh.orders.find((o) => o.id === orderId && o.status === 'open');
  const actionId = `${file.seed}-${state.version + 1}`;
  const outbound: OutboundAction | null =
    tab === 'market'
      ? { type: 'SELL_TO_MARKET', actionId, payload: { picks } }
      : tab === 'order' && order
        ? { type: 'FULFILL_ORDER', actionId, payload: { orderId: order.id, picks } }
        : null;
  const out = outbound && picks.length ? previewOutbound(state, outbound, 'draft') : null;
  const put =
    batch && target
      ? previewPutaway(state, { batchId: batch.batchId, slotId: target, quantity: qty })
      : lastPut?.preview;
  const path = put?.ok ? put.path : out?.ok ? out.tripPath : [];
  const mode = batch
    ? '上架模式'
    : tab === 'market'
      ? '自由市场出售'
      : order
        ? '按单配货'
        : '货位总览';
  function switchTab(next: Tab) {
    setLastPut(null);
    setTab(next);
    setOrderId(null);
    setBatchId(null);
    setPicks([]);
    hover(null);
  }
  function chooseBatch(b: InventoryBatch) {
    switchTab('buy');
    setBatchId(b.batchId);
    setQty(Math.min(b.quantity, SKUS[b.skuId].slotCapacity));
  }
  function openModal(next: Modal) {
    setDialogError('');
    setModal(next);
  }
  async function exclusive(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function persist(next: SaveFile) {
    try {
      await storage.save(next);
      setSaveIssue('');
    } catch (error) {
      setSaveIssue('自动存档失败 · ' + errorMessage(error) + '。可导出当前进度。');
    }
  }
  function act(action: GameAction) {
    void exclusive(async () => {
      setLastPut(null);
      const result = dispatchAction(state, action);
      if (!result.ok) {
        setReceipt({ text: result.error.code + ' · ' + result.error.message, bad: true });
        return;
      }
      const next = { ...file, state: result.nextState };
      setFile(next);
      setReceipt({ text: result.events.map(describeEvent).join('；'), bad: false });
      if (action.type === 'PUTAWAY') {
        const rest = next.state.warehouses[next.state.activeWarehouseId]!.staging.find(
          (b) => b.batchId === action.payload.batchId,
        );
        if (rest) chooseBatch(rest);
        else {
          setBatchId(null);
          hover(null);
        }
        // 触屏没有悬停，保留本次实际采用的路线，直到下一次作业。
        const placed = previewPutaway(state, action.payload);
        if (placed.ok) setLastPut({ slotId: action.payload.slotId, preview: placed });
      }
      if (action.type === 'FULFILL_ORDER' || action.type === 'SELL_TO_MARKET') {
        setPicks([]);
        setOrderId(null);
      }
      if (action.type === 'END_DAY') {
        const end = result.events.find((e) => e.type === 'DAY_ENDED')!;
        setBill({
          summary: end.summary,
          arrivals: result.events.flatMap((e) => (e.type === 'BATCH_RECEIVED' ? [e.batch] : [])),
        });
        switchTab('buy');
        openModal('bill');
      }
      await persist(next);
    });
  }
  function chooseSlot(slotId: SlotId) {
    setLastPut(null);
    hover(slotId);
    if (batch) {
      act({
        type: 'PUTAWAY',
        actionId,
        payload: { batchId: batch.batchId, slotId, quantity: qty },
      });
      return;
    }
    if (!outbound) {
      setReceipt({
        text: `${slotId} · 选择月台批次上架，或在客户订单 / 自由市场中开始拣货。`,
        bad: false,
      });
      return;
    }
    const stock = wh.slots[slotId].batch;
    if (!stock) {
      setReceipt({ text: slotId + ' 为空位，请选择在架批次。', bad: true });
      return;
    }
    if (picks.some((p) => p.slotId === slotId)) {
      setPicks(picks.filter((p) => p.slotId !== slotId));
      return;
    }
    // 只是选单的初始输入，订单能否提交由 previewOutbound / dispatchAction 判定。
    const requested = order?.items.find((item) => item.skuId === stock.skuId);
    const selected = picks.reduce(
      (n, p) => n + (wh.slots[p.slotId].batch?.skuId === stock.skuId ? p.quantity : 0),
      0,
    );
    const needed = requested && requested.quantity > selected ? requested.quantity - selected : 1;
    setPicks([
      ...picks,
      { slotId, quantity: order ? Math.min(stock.quantity, needed) : stock.quantity },
    ]);
  }
  function replace(source?: File) {
    void exclusive(async () => {
      try {
        const next = source ? await storage.importJson(await source.text()) : newFile();
        if (!source) await storage.save(next);
        setFile(next);
        setSaveIssue('');
        setBill(null);
        switchTab('buy');
        openModal(null);
        setReceipt({
          text: source ? `存档已导入，已恢复第 ${next.state.day} 天的仓库。` : '新仓库已开业。',
          bad: false,
        });
      } catch (error) {
        setDialogError('存档操作失败 · ' + errorMessage(error));
      }
    });
  }
  const daily = wh.dailyActivity;
  const preview = put ? (
    put.ok ? (
      <>
        <strong>{batch && target ? target : `刚上架 · ${lastPut?.slotId}`}</strong> · 往返{' '}
        {put.steps} 步 · 上架费 {money(put.fee)}{' '}
        {put.warnings.map((w) => (
          <b className="warning" key={w}>
            {warningText[w]}
          </b>
        ))}
      </>
    ) : (
      <b className="urgent">
        {put.error.code} · {put.error.message}
      </b>
    )
  ) : out ? (
    out.ok ? (
      <>
        <strong>拣货 {out.tripSteps} 步</strong> · 拣货费 {money(out.fee)} · 预计营收{' '}
        {money(out.revenue)} · 预计净额 {money(out.net)}
        {!out.complete && <small> 按当前已拣数量估算，配齐后可出库。</small>}
        {out.fifoViolations.length > 0 && (
          <b className="warning">
            FIFO 违规提醒 · {out.fifoViolations.map((id) => SKUS[id].name).join('、')}
          </b>
        )}
      </>
    ) : (
      <b className="urgent">
        {out.error.code} · {out.error.message}
      </b>
    )
  ) : batch ? (
    '悬停货位可预览路径和费用，点击货位确认上架。'
  ) : outbound ? (
    '点击在架批次加入清单，即可预览拣货路线和收支。'
  ) : (
    '从月台选择一批货物，即可预览上架路线。'
  );
  return (
    <main className="shell" aria-busy={busy}>
      <header className="mast">
        <div className="brand">
          <span className="brand-icon">
            <Art kind="crate" />
          </span>
          <div>
            <h1>禾仓作业所</h1>
            <small>仓储经营台</small>
          </div>
        </div>
        <div className="tools">
          <button onClick={() => openModal('history')}>
            <Icon name="book" />
            历史账本
          </button>
          <button onClick={() => openModal('save')}>
            <Icon name="save" />
            导出/导入存档
          </button>
          <button onClick={() => openModal('new')}>
            <Icon name="reset" />
            新开一局
          </button>
        </div>
      </header>
      <section className="metrics" aria-label="经营概况">
        <div className="day">
          <Icon name="sun" />
          <span>
            营业日<strong>第 {state.day} 天</strong>
          </span>
        </div>
        <div className="cash">
          <small>现金余额</small>
          <strong>{money(wh.cash)}</strong>
        </div>
        <div>
          <small>今日营收</small>
          <strong>{money(daily.revenue)}</strong>
        </div>
        <div>
          <small>今日支出</small>
          <strong>{money(dailySpend(daily))}</strong>
        </div>
        <div>
          <small>行走步数</small>
          <strong>
            {daily.totalSteps} <em>步</em>
          </strong>
        </div>
        <div>
          <small>货位占用</small>
          <strong>
            {Object.values(wh.slots).filter((s) => s.batch).length}
            <em> / {LAYOUT.length}</em>
          </strong>
        </div>
        <button
          className="settle"
          disabled={busy}
          onClick={() => act({ type: 'END_DAY', payload: {}, actionId })}
        >
          结束今天并结算 <Icon name="arrow" />
        </button>
      </section>
      {saveIssue && (
        <p className="alert" role="alert">
          {saveIssue}
        </p>
      )}
      <div className="workspace">
        <WorkPanel
          tab={tab}
          switchTab={switchTab}
          state={state}
          warehouse={wh}
          order={order}
          selectOrder={(id) => {
            if (id !== orderId) setPicks([]);
            setOrderId(id);
          }}
          picks={picks}
          edit={(id, q) =>
            setPicks(picks.map((p) => (p.slotId === id ? { ...p, quantity: q } : p)))
          }
          remove={(id) => setPicks(picks.filter((p) => p.slotId !== id))}
          ready={!!out?.ok && out.complete && !busy}
          confirm={() => {
            if (outbound) act(outbound);
          }}
          buy={(type, skuId, quantity) => act({ type, actionId, payload: { skuId, quantity } })}
        />
        <div className="operations">
          <Warehouse
            warehouse={wh}
            picks={picks}
            path={path}
            target={target}
            hover={hover}
            choose={chooseSlot}
            preview={preview}
            mode={mode}
            batch={batch}
            selectBatch={chooseBatch}
            qty={qty}
            changeQty={setQty}
            cancel={() => {
              setLastPut(null);
              setBatchId(null);
              hover(null);
            }}
          />
          <div className={'receipt ' + (receipt.bad ? 'error' : '')} role="status">
            <b>操作回执</b>
            <span>{receipt.text}</span>
          </div>
        </div>
      </div>
      {modal && (
        <Dialog
          title={
            { bill: '当日结算账单', history: '历史账本', new: '新开一局', save: '导出/导入存档' }[
              modal
            ]
          }
          close={() => {
            if (!busy) openModal(null);
          }}
        >
          {modal === 'bill' && bill && (
            <>
              <Bill {...bill} />
              <button className="primary full" onClick={() => openModal(null)}>
                进入第 {state.day} 天 <Icon name="arrow" />
              </button>
            </>
          )}
          {modal === 'history' && <History summaries={wh.summaries} />}
          {modal === 'new' && (
            <>
              <p>新仓库将替换当前第 {state.day} 天的进度。可以先导出一份存档。</p>
              <div className="dialog-actions">
                <button onClick={() => exportFile(file)}>导出当前存档</button>
                <button className="primary" disabled={busy} onClick={() => replace()}>
                  确认新开一局
                </button>
              </div>
            </>
          )}
          {modal === 'save' && (
            <>
              <p>导出包含经营进度与操作流水的 JSON 文件。导入成功后将替换当前仓库。</p>
              <div className="dialog-actions">
                <button
                  onClick={() => {
                    exportFile(file);
                    setReceipt({ text: '已导出当前仓库存档。', bad: false });
                  }}
                >
                  导出 JSON
                </button>
                <ImportFile read={replace} />
              </div>
            </>
          )}
          {dialogError && (
            <p className="alert" role="alert">
              {dialogError}
            </p>
          )}
        </Dialog>
      )}
    </main>
  );
}
