import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createParkState,
  FACILITY_UPGRADES,
  slotEffectiveCapacity,
  dispatchAction,
  availableCapacitySlots,
  CRITICAL_HUMIDITY,
  DESICCANT,
  OUTDOOR_HUMIDITY,
  previewPutaway,
  previewOutbound,
  outboundTravelFee,
  recommendBatchFifoPicks,
  recommendFifoPicks,
  SKUS,
  type GameAction,
  type ActionResult,
  type NeighborPersonality,
  type OutboundAction,
  type PerformanceReport,
  INSPECTION_FEES,
  REAR_CROSS_AISLE_Y,
  type Point,
  type SkuId,
  type SlotId,
} from '@storage/game-core';
import type { LegacyV1Snapshot, SaveFileV2 } from './persistence/parkStorageAdapter';
import { parkReader, useParkSaveLock, type ParkSaveAccess } from './persistence/useParkSaveLock';
import { Bill, useTransactions } from './Ledger';
import { ParkScene } from './scene/ParkScene';
import {
  buildSlotPreviewRoute,
  createFleetSimulation,
  flushFleetSimulation,
} from './scene/fleetTraffic';
import { routeToWorldPoints, STATIONS, type Station } from './scene/parkWorld';
import { getBeijingLightingMode } from './scene/beijingLighting';
import { Dialog, Quantity, money, warningText } from './ui';
import {
  art,
  manifestWarning,
  pickedBySku,
  phases,
  personalities,
  phaseTitles,
  type Act,
  type ActiveOverlay,
  recordFleetAction,
  type ParkGame,
} from './parkUi';
import { useDispatchDraft } from './stations/useDispatchDraft';
import { DispatchClipboard } from './stations/DispatchClipboard';
import { OfficeDeskModal } from './stations/OfficeDeskModal';
import { NeighborModal } from './stations/NeighborModal';
import { RentalMarketModal } from './stations/RentalMarketModal';
import { BulletinModal } from './stations/BulletinModal';
import { SaveControls, downloadJson } from './SaveControls';

const weatherLabels = { sunny: '☀ 晴', cloudy: '☁ 云', rainy: '☂ 雨' };
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function newFile(
  personality: NeighborPersonality = 'reciprocal',
  seed = crypto.getRandomValues(new Uint32Array(1))[0]!,
): SaveFileV2 {
  return { formatVersion: 2, seed, state: createParkState(seed, { personality }) };
}

function receipt(action: GameAction, r: Extract<ActionResult, { ok: true }>) {
  const deal = r.parkEvents?.[0];
  if (deal) {
    if (deal.type === 'BATCH_INSPECTED')
      return deal.defectsFound
        ? `检出 ${deal.defectsFound} 件次品 · 退款 ¥${deal.refund} · 补偿 ¥${deal.bonus}`
        : '本次质检未检出次品';
    if (deal.type === 'RUSH_AWARDED')
      return deal.winner === null
        ? '已开标 · 本次流标'
        : (deal.winner === 'player' ? 'A 仓' : 'B 仓') + '中标 · ' + money(deal.totalBid!);
    return (
      {
        NEIGHBOR_COUNTER: '邻仓还价',
        NEIGHBOR_DEAL: '双方成交',
        NEIGHBOR_REFUSED: '邻仓协商结束 · 未成交',
      }[deal.type] +
      ' · ' +
      money(deal.price)
    );
  }
  const notes = r.events.flatMap((e) => {
    switch (e.type) {
      case 'BATCH_ORDERS_FULFILLED':
        return [
          `波次装车（${e.orderIds.length} 单）· ${e.tripSteps} 步 · 搬运 ${money(outboundTravelFee(e))} + 分拣 ${money(e.sortingFee)}${e.crossDockFee ? ` + 越库 ${money(e.crossDockFee)}` : ''} · 营收 ${money(e.revenue)}`,
        ];
      case 'ORDER_FULFILLED':
      case 'MARKET_SALE':
        return [
          '已出库 · 营收 ' +
            money(e.revenue) +
            ' · ' +
            e.tripSteps +
            ' 步 · 拣货费 ' +
            money(e.fee),
        ];
      case 'WARN_CHILLED_MISPLACED':
      case 'WARN_INCOMPATIBLE_ADJACENT':
      case 'WARN_RACK_COST_SUBOPTIMAL':
        return [warningText[e.type]];
      case 'FIFO_VIOLATION':
        return ['FIFO 提醒 · ' + SKUS[e.skuId].name];
      case 'PURCHASE_PLACED':
        return ['订货成功 · 第 ' + e.purchase.arrivalDay + ' 天到货'];
      case 'BATCH_RECEIVED':
        return [SKUS[e.batch.skuId].name + ' × ' + e.batch.quantity + ' 已到月台'];
      case 'DAY_ENDED':
        return ['第 ' + e.summary.day + ' 天已结账 · 期末现金 ' + money(e.summary.closingCash)];
      case 'SLOT_RELOCATED':
        return [
          `${e.fromSlotId} → ${e.toSlotId} · 移库 ${e.quantity} 件 · ${e.steps} 步 · ${money(e.fee)}`,
        ];
      case 'PUTAWAY_COMPLETED':
        return action.type === 'QUICK_PUTAWAY'
          ? []
          : [e.slotId + ' 已上架 ' + e.quantity + ' 件 · ' + e.steps + ' 步 · ' + money(e.fee)];
      case 'WARN_PUTAWAY_PARTIAL':
        return [
          `⚠ 月台仍剩 ${e.remainingBatches} 批（共 ${e.remainingUnits} 件）无可用合规货格，过夜将计滞留费`,
        ];
    }
  });
  if (action.type === 'QUICK_PUTAWAY') {
    const putCount = r.events.filter((e) => e.type === 'PUTAWAY_COMPLETED').length;
    const partial = r.events.some((e) => e.type === 'WARN_PUTAWAY_PARTIAL');
    notes.unshift((partial ? '快捷理货部分完成 · 已上架 ' : '快捷理货完成 · ') + putCount + ' 格');
  }
  if (action.type === 'SLEEP_NEXT_DAY') notes.unshift('第 ' + r.nextState.day + ' 天开工');
  if (action.type === 'RENT_PUBLIC_FORKLIFT')
    notes.push('已租入 ' + action.payload.count + ' 台叉车');
  if (action.type === 'UPGRADE_FACILITY')
    notes.push(FACILITY_UPGRADES[action.payload.facilityId].name + ' · 改造完成');
  if (action.type === 'ENTER_BIDDING') notes.push('上午暗标已开始');
  if (action.type === 'SET_VENTILATION')
    notes.push(action.payload.mode === 'seal' ? 'A 仓已密封' : 'A 仓已开窗通风');
  if (action.type === 'APPLY_DESICCANT')
    notes.push(`已投放生石灰 · 库内湿度 ${r.nextState.park!.humidity.player}%`);
  return [...new Set(notes)].join(' · ');
}

export function App() {
  const { access, attempt, retry } = useParkSaveLock();
  const [unsaved, setUnsaved] = useState<SaveFileV2 | null>(null);
  useEffect(() => {
    if (!unsaved) return;
    function warnBeforeLeaving(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [unsaved]);
  if (access.mode === 'checking') return <main className="recovery">正在检查存档写入权…</main>;
  // A grant always mounts a new session and validates the persisted file before enabling play.
  return (
    <ParkSession
      key={`${attempt}-${access.mode}`}
      access={access}
      retry={retry}
      unsaved={unsaved}
      setUnsaved={setUnsaved}
    />
  );
}

function ReaderLedger({ state }: { state: ParkGame }) {
  const ledgers = state.park.ledgers.player;
  const [day, setDay] = useState(ledgers.at(-1)?.day);
  const rows = useTransactions(state);
  const ledger = ledgers.find((item) => item.day === day);
  if (!ledger) return <p>傍晚发车后可查看第一张流水账。</p>;
  return (
    <>
      <label>
        营业日{' '}
        <select value={day} onChange={(e) => setDay(Number(e.target.value))}>
          {ledgers.map((item) => (
            <option key={item.day} value={item.day}>
              第 {item.day} 天
            </option>
          ))}
        </select>
      </label>
      <Bill ledger={ledger} transactions={rows.get(ledger.day)} />
    </>
  );
}

function ParkSession({
  access,
  retry,
  unsaved,
  setUnsaved,
}: {
  access: ParkSaveAccess;
  retry: () => void;
  unsaved: SaveFileV2 | null;
  setUnsaved: (file: SaveFileV2 | null) => void;
}) {
  const writer = access.mode === 'writer' ? access.writer : null;
  const [viewLedger, setViewLedger] = useState(false);
  const [file, setFile] = useState<SaveFileV2 | null>(null);
  const [legacyV1, setLegacyV1] = useState<LegacyV1Snapshot | null>(null);
  const [problem, setProblem] = useState('');
  const [issue, setIssue] = useState('');
  const [session, setSession] = useState(0);
  const [loading, setLoading] = useState(false);
  const [initialized, setInitialized] = useState(false);

  function reload() {
    try {
      setLegacyV1(parkReader.detectLegacyV1());
      setFile(writer ? writer.storage.loadForWriter() : parkReader.load());
      setProblem('');
    } catch (err) {
      setFile(null);
      setProblem(message(err));
    } finally {
      setInitialized(true);
    }
  }
  useEffect(reload, []);

  function replace(f: SaveFileV2) {
    setUnsaved(null);
    setFile(f);
    setSession((n) => n + 1);
    setProblem('');
    setIssue('');
  }

  async function read(source: File) {
    if (!writer?.isCurrent()) return;
    setLoading(true);
    try {
      const raw = await source.text();
      if (writer.isCurrent()) replace(writer.storage.importJson(raw));
    } catch (err) {
      if (writer.isCurrent()) setProblem('导入失败 · ' + message(err));
    } finally {
      if (writer.isCurrent()) setLoading(false);
    }
  }

  function start(p: NeighborPersonality, seed?: number) {
    if (!writer?.isCurrent()) return;
    const fresh = newFile(p, seed);
    try {
      writer.storage.save(fresh);
      replace(fresh);
    } catch (err) {
      setProblem('新建存档失败 · ' + message(err));
    }
  }

  const exportLegacySave = legacyV1
    ? () =>
        downloadJson(
          legacyV1.valid
            ? '禾仓-v1旧档-第' + legacyV1.file.state.day + '天.json'
            : '禾仓-v1旧档-原始备份.json',
          legacyV1.valid ? legacyV1.json : legacyV1.raw,
        )
    : undefined;

  const controls = (
    <>
      <fieldset disabled={loading} className="save-controls">
        {file && (
          <p>
            本局 Seed {file.seed} · B 仓对手 {personalities[file.state.park.neighbor.personality]} ·
            第 {file.state.day} 天 · 已记录 {file.state.version} 条命令
          </p>
        )}
        <SaveControls
          writable={!!writer}
          read={read}
          newGame={start}
          firstStart={!file && !legacyV1 && !problem}
          exportSave={
            file
              ? () =>
                  downloadJson('禾仓-第' + file.state.day + '天.json', parkReader.exportJson(file))
              : undefined
          }
          exportLegacySave={exportLegacySave}
        />
        {problem && <p role="alert">{problem}</p>}
        {loading && <p>正在读取存档…</p>}
      </fieldset>
      {writer && (
        <button
          type="button"
          onClick={() => {
            if (!issue || window.confirm('当前进度未能保存。建议先导出 JSON，仍要释放写入权吗？'))
              writer.release();
          }}
        >
          释放写入权
        </button>
      )}
    </>
  );

  if (!initialized) return <main className="recovery">正在读取园区…</main>;
  if (access.mode === 'reader') {
    return (
      <main className="recovery">
        <h1>禾仓物流园 · 只读查看</h1>
        <p role="status">{access.reason}</p>
        <p>本页显示最近读取的存档。可刷新查看最新进度。</p>
        {unsaved && (
          <section aria-label="未保存进度">
            <p role="alert">
              第 {unsaved.state.day} 天的 {unsaved.state.version}{' '}
              条命令仅保留在本页内存中。请先导出备份，再继续接管。
            </p>
            <button
              type="button"
              onClick={() => downloadJson('禾仓-未保存进度.json', parkReader.exportJson(unsaved))}
            >
              导出未保存进度
            </button>
            <button
              type="button"
              onClick={() => {
                if (window.confirm('放弃本页未保存的进度？已导出的 JSON 可在取得写入权后导入。'))
                  setUnsaved(null);
              }}
            >
              放弃未保存进度
            </button>
          </section>
        )}
        <div className="form-line">
          <button type="button" onClick={reload}>
            刷新存档
          </button>
          {access.canRetry && (
            <button type="button" disabled={!!unsaved} onClick={retry}>
              尝试接管经营
            </button>
          )}
          {file && (
            <button type="button" onClick={() => setViewLedger(true)}>
              查看账簿
            </button>
          )}
        </div>
        {!file && !problem && <p>尚无园区存档。</p>}
        {controls}
        {viewLedger && file && (
          <Dialog title="逐日流水账" variant="ledger" close={() => setViewLedger(false)}>
            <ReaderLedger state={file.state} />
          </Dialog>
        )}
      </main>
    );
  }

  if (!file) {
    return (
      <main className="recovery">
        <h1>禾仓物流园</h1>
        {problem ? (
          <>
            <h2>存档读取失败</h2>
            {controls}
          </>
        ) : legacyV1 ? (
          <>
            <h2>检测到 v1 单仓旧版存档</h2>
            <p>
              {legacyV1.valid
                ? `已发现本地 v1 单仓旧档（Seed ${legacyV1.file.seed} · 第 ${legacyV1.file.state.day} 天 · 已记录 ${legacyV1.file.state.version} 条命令）。当前 v2 双仓园区采用全新四时段协议，暂不支持自动迁移。系统已阻止自动新建覆盖，请先导出备份旧档后，再新开一局或导入 v2 存档。`
                : `已发现本地 v1 旧档键（校验信息：${legacyV1.error}）。系统已阻止自动新建覆盖，请先导出原始备份后再新开一局或导入 v2 存档。`}
            </p>
            {controls}
          </>
        ) : (
          <>
            <h2>开始经营</h2>
            <p>快速开局体验园区，或使用老师指定的 Seed 和对手开始实验。</p>
            {controls}
          </>
        )}
      </main>
    );
  }

  return (
    <Game
      key={session}
      file={file}
      isCurrentWriter={access.writer.isCurrent}
      update={(next) => {
        setFile(next);
        try {
          access.writer.storage.save(next);
          setUnsaved(null);
          setIssue('');
        } catch (err) {
          setUnsaved(next);
          setIssue('自动存档失败 · ' + message(err) + '。可在办公桌导出当前进度。');
        }
      }}
      issue={issue}
      controls={controls}
      loading={loading}
    />
  );
}

const modalTitles: Record<Exclude<ActiveOverlay, null | 'dispatch' | 'neighbor'>, string> = {
  bulletin: STATIONS.bulletin.name,
  rental: STATIONS.rental.name,
  desk: STATIONS.desk.name,
  guide: '园区操作说明',
};

const modalVariants: Record<
  Exclude<ActiveOverlay, null | 'dispatch' | 'neighbor'>,
  'wood' | 'cork' | 'ledger'
> = {
  bulletin: 'cork',
  rental: 'wood',
  desk: 'ledger',
  guide: 'wood',
};

function Game({
  file,
  isCurrentWriter,
  update,
  issue,
  controls,
  loading,
}: {
  file: SaveFileV2;
  isCurrentWriter: () => boolean;
  update: (f: SaveFileV2) => void;
  issue: string;
  controls: React.ReactNode;
  loading: boolean;
}) {
  const { state } = file;
  const { park } = state;
  const wh = state.warehouses.player!;
  const fleet = park.fleets.player;
  const cap = availableCapacitySlots(fleet);
  const canHandleStock = park.phase === 'morning' || park.phase === 'dispatch';
  const humid = park.humidity.player > CRITICAL_HUMIDITY;
  const openOrders = useMemo(() => wh.orders.filter((o) => o.status === 'open'), [wh.orders]);

  const [overlay, setOverlay] = useState<ActiveOverlay>(null);
  const [deskTab, setDeskTab] = useState(0);
  const [deskVisit, setVisit] = useState(0);
  const [toast, setToast] = useState({ text: '', bad: false });
  const [light, setLight] = useState(() => getBeijingLightingMode());

  // 底部热键栏手持货箱状态
  const [heldBatchId, setHeldBatchId] = useState<string | null>(null);
  const [heldQty, setHeldQty] = useState(1);
  const [heatOn, setHeatOn] = useState(false);
  const [moveSource, setMoveSource] = useState<SlotId | null>(null);
  const [moveQty, setMoveQty] = useState(1);
  const heatActive = heatOn && !heldBatchId && overlay === null && canHandleStock;
  useEffect(() => {
    if (!heatActive) {
      setMoveSource(null);
      setHeatOn(false);
    }
  }, [heatActive]);
  function selectMoveSlot(slotId: SlotId) {
    if (!moveSource) {
      const batch = wh.slots[slotId].batch;
      if (!batch) {
        setToast({ text: '请选择有货的源货格', bad: true });
        return;
      }
      setMoveSource(slotId);
      setMoveQty(batch.quantity);
    } else if (
      act({
        type: 'RELOCATE_SLOT',
        payload: { fromSlotId: moveSource, toSlotId: slotId, quantity: moveQty },
      })
    )
      setMoveSource(null);
  }
  const [hoveredSlot, setHoveredSlot] = useState<SlotId | null>(null);
  const [nearSlotId, setNearSlotId] = useState<SlotId | null>(null);

  const {
    dispatchMode,
    setDispatchMode,
    selectedOrder,
    setSelectedOrderId,
    selectedBatchOrders,
    setBatchOrderIds,
    picks,
    setPicks,
    stagingPicks,
    setStagingPicks,
    routing,
    setRouting,
    fifoOn,
    setFifoOn,
    clearPicks,
    changeDispatchMode,
    selectOrder,
    toggleBatchOrder,
  } = useDispatchDraft(openOrders);

  const simulationRef = useRef<ReturnType<typeof createFleetSimulation> | null>(null);
  if (!simulationRef.current) simulationRef.current = createFleetSimulation(fleet);
  const sim = simulationRef.current;
  useEffect(() => () => flushFleetSimulation(sim), [sim]);

  useEffect(() => {
    const timer = window.setInterval(() => setLight(getBeijingLightingMode()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!toast.text || toast.bad) return;
    const t = window.setTimeout(() => setToast({ text: '', bad: false }), 5200);
    return () => clearTimeout(t);
  }, [toast]);

  // 保证选中的热键栏批次仍存在
  const heldBatch = useMemo(
    () => (heldBatchId ? (wh.staging.find((b) => b.batchId === heldBatchId) ?? null) : null),
    [wh.staging, heldBatchId],
  );
  useEffect(() => {
    if (heldBatchId && !heldBatch) {
      setHeldBatchId(null);
    }
  }, [heldBatchId, heldBatch]);

  // 数字键 1-6 快捷拿取热键栏货箱，Esc 收起当前手头箱子或夹板
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT')) return;

      if (e.key === 'Escape') {
        if (heatActive) setHeatOn(false);
        else if (overlay === 'dispatch') {
          clearPicks();
          setOverlay(null);
        } else if (heldBatchId) setHeldBatchId(null);
        return;
      }

      if (overlay === null && e.key >= '1' && e.key <= '6') {
        const idx = Number(e.key) - 1;
        const batch = wh.staging[idx];
        if (!batch) return;
        e.preventDefault();
        if (heldBatchId === batch.batchId) {
          setHeldBatchId(null);
        } else {
          setHeldBatchId(batch.batchId);
          setHeldQty(Math.min(batch.quantity, SKUS[batch.skuId].slotCapacity));
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [overlay, heldBatchId, wh.staging, heatActive, clearPicks]);

  const act: Act = useCallback(
    (input) => {
      if (!isCurrentWriter()) return false;
      const action = { ...input, actionId: file.seed + '-' + (state.version + 1) };
      const result = dispatchAction(state, action);
      if (!result.ok) {
        console.debug(result.error.code, result.error.message);
        setToast({ text: result.error.message, bad: true });
        return false;
      }
      const nextState = result.nextState as ParkGame;
      recordFleetAction(sim, state, action, result);
      if (state.warehouses.player!.staging !== nextState.warehouses.player!.staging)
        setStagingPicks([]);
      if (action.type === 'INSPECT_BATCH') {
        const remaining = nextState.warehouses.player!.staging.find(
          (b) => b.batchId === action.payload.batchId,
        );
        if (remaining) setHeldQty((qty) => Math.min(qty, remaining.quantity));
      }
      update({ ...file, state: nextState });
      const hasPartialWarn = result.events.some((e) => e.type === 'WARN_PUTAWAY_PARTIAL');
      setToast({ text: receipt(action, result), bad: hasPartialWarn });

      if (action.type === 'SLEEP_NEXT_DAY') {
        setOverlay(null);
        setHeldBatchId(null);
        clearPicks();
      }
      return true;
    },
    [file, state, isCurrentWriter, update, sim, clearPicks],
  );

  const openStation = useCallback(
    (id: Station) => {
      if (id === 'shelf') {
        if (!wh.staging.length && park.phase === 'dispatch') {
          setHeldBatchId(null);
          setDispatchMode('order');
          clearPicks();
          setOverlay('dispatch');
        } else if (wh.staging.length > 0) {
          const first = wh.staging[0]!;
          setHeldBatchId(first.batchId);
          setHeldQty(Math.min(first.quantity, SKUS[first.skuId].slotCapacity));
          setOverlay(null);
          setToast({
            text: `已抱起 ${SKUS[first.skuId].name}，点击高亮货格或走近按 E 上架`,
            bad: false,
          });
        } else {
          setToast({
            text:
              park.phase === 'bidding'
                ? '上午暗标阶段，请先前往院子公告板投出或放弃暗标'
                : '月台暂存区已清空，请查看今日待办继续推进阶段',
            bad: false,
          });
        }
        return;
      }
      setDeskTab(0);
      setHeldBatchId(null);
      setOverlay(id);
    },
    [park.phase, wh.staging, clearPicks],
  );

  const closeOverlay = () => {
    if (!loading) setOverlay(null);
  };

  const dismissDispatch = useCallback(() => {
    setOverlay((cur) => (cur === 'dispatch' ? null : cur));
  }, []);

  function openDesk(tab: number) {
    setDeskTab(tab);
    setVisit((n) => n + 1);
    setHeldBatchId(null);
    setOverlay('desk');
  }

  function toggleHoldBatch(batchIndex: number) {
    const b = wh.staging[batchIndex];
    if (!b) return;
    if (heldBatchId === b.batchId) {
      setHeldBatchId(null);
    } else {
      setHeldBatchId(b.batchId);
      setHeldQty(Math.min(b.quantity, SKUS[b.skuId].slotCapacity));
    }
  }

  // 手持货箱悬停或走近时的实时上架预览
  const activePutawaySlot = heldBatch ? (hoveredSlot ?? nearSlotId) : null;
  const putawayPreview = useMemo(() => {
    if (!heldBatch || !activePutawaySlot) return null;
    return previewPutaway(state, {
      batchId: heldBatch.batchId,
      slotId: activePutawaySlot,
      quantity: heldQty,
    });
  }, [state, heldBatch, activePutawaySlot, heldQty]);

  function handlePutawaySlot(slotId: SlotId) {
    if (!heldBatch) return;
    const payload = { batchId: heldBatch.batchId, slotId, quantity: heldQty };
    const skuId = heldBatch.skuId;
    if (act({ type: 'PUTAWAY', payload })) {
      const remaining = heldBatch.quantity - heldQty;
      if (remaining > 0) {
        setHeldQty(Math.min(remaining, SKUS[skuId].slotCapacity));
      } else {
        setHeldBatchId(null);
      }
    }
  }

  // 实景拣货模式
  const pickingActive = overlay === 'dispatch';
  const outboundAction: OutboundAction | null = useMemo(() => {
    if (!pickingActive) return null;
    if (dispatchMode === 'market') {
      return { type: 'SELL_TO_MARKET', actionId: 'preview', payload: { picks, routing } };
    }
    if (dispatchMode === 'batch') {
      return selectedBatchOrders.length >= 2
        ? {
            type: 'FULFILL_BATCH_ORDERS',
            actionId: 'preview',
            payload: {
              orderIds: selectedBatchOrders.map((o) => o.id),
              picks,
              routing,
              stagingPicks,
            },
          }
        : null;
    }
    if (!selectedOrder) return null;
    return {
      type: 'FULFILL_ORDER',
      actionId: 'preview',
      payload: { orderId: selectedOrder.id, picks, routing, stagingPicks },
    };
  }, [
    pickingActive,
    dispatchMode,
    selectedOrder,
    selectedBatchOrders,
    picks,
    routing,
    stagingPicks,
  ]);

  const outboundPreview = useMemo(() => {
    if (!outboundAction || (!picks.length && !stagingPicks.length)) return null;
    return previewOutbound(state, outboundAction, 'draft');
  }, [state, outboundAction, picks, stagingPicks]);

  const recommendedSlotIds = useMemo(() => {
    if (!pickingActive || !fifoOn) return new Set<SlotId>();
    const recommended =
      dispatchMode === 'batch' && selectedBatchOrders.length >= 2
        ? recommendBatchFifoPicks(state, selectedBatchOrders)
        : dispatchMode === 'order' && selectedOrder
          ? recommendFifoPicks(state, selectedOrder)
          : [];
    return new Set(recommended.map((p) => p.slotId));
  }, [pickingActive, dispatchMode, fifoOn, selectedOrder, selectedBatchOrders, state]);

  const pickingOrderDemand = useMemo(() => {
    if (!pickingActive || dispatchMode === 'market') return undefined;
    const orders =
      dispatchMode === 'batch' ? selectedBatchOrders : selectedOrder ? [selectedOrder] : [];
    const map = new Map<SkuId, number>();
    for (const item of orders.flatMap((o) => o.items)) {
      map.set(item.skuId, (map.get(item.skuId) ?? 0) + item.quantity);
    }
    return map;
  }, [pickingActive, dispatchMode, selectedOrder, selectedBatchOrders]);

  const selectedQuantities = pickedBySku(wh, picks, stagingPicks);
  function handlePickSlot(slotId: SlotId) {
    const batch = wh.slots[slotId].batch;
    if (!batch) return;
    const selectedQty = selectedQuantities.get(batch.skuId) ?? 0;
    if (!pickingActive) {
      if (park.phase === 'bidding') {
        setToast({ text: '上午暗标阶段暂不能出库，请先前往急单公告板开标', bad: false });
        return;
      }
      if (park.phase === 'evening') {
        setToast({ text: '晚间已打烊，请回办公桌订货并进入明天', bad: false });
        return;
      }
      setHeldBatchId(null);
      if (park.phase === 'morning' || openOrders.length === 0) {
        setDispatchMode('market');
        setStagingPicks([]);
        setPicks([{ slotId, quantity: batch.quantity }]);
        setOverlay('dispatch');
        return;
      }
      if (dispatchMode === 'batch' && selectedBatchOrders.length >= 2) {
        const demand = selectedBatchOrders
          .flatMap((o) => o.items)
          .filter((i) => i.skuId === batch.skuId)
          .reduce((n, i) => n + i.quantity, 0);
        if (!picks.some((p) => p.slotId === slotId) && demand > selectedQty) {
          setPicks([
            ...picks,
            { slotId, quantity: Math.min(batch.quantity, demand - selectedQty) },
          ]);
        } else if (demand === 0) {
          setToast({ text: '已打开波次夹板 · 当前波次不含该商品', bad: false });
        }
        setOverlay('dispatch');
        return;
      }
      const targetOrder = selectedOrder?.items.some((i) => i.skuId === batch.skuId)
        ? selectedOrder
        : openOrders.find((o) => o.items.some((i) => i.skuId === batch.skuId));
      if (targetOrder) {
        const switching = dispatchMode !== 'order' || targetOrder.id !== selectedOrder?.id;
        setDispatchMode('order');
        setSelectedOrderId(targetOrder.id);
        if (switching) setStagingPicks([]);
        const basePicks = switching ? [] : picks;
        const demand = targetOrder.items
          .filter((i) => i.skuId === batch.skuId)
          .reduce((n, i) => n + i.quantity, 0);
        const picked = switching ? 0 : selectedQty;
        if (!basePicks.some((p) => p.slotId === slotId) && demand > picked) {
          setPicks([...basePicks, { slotId, quantity: Math.min(batch.quantity, demand - picked) }]);
        } else if (switching) {
          setPicks(basePicks);
        }
        setOverlay('dispatch');
      } else {
        setDispatchMode('market');
        setStagingPicks([]);
        setPicks([{ slotId, quantity: batch.quantity }]);
        setOverlay('dispatch');
        setToast({ text: '当前待发订单不含该商品，已切至「自由市场」准备出售', bad: false });
      }
      return;
    }
    if (!outboundAction) return;
    if (picks.some((p) => p.slotId === slotId)) {
      setPicks(picks.filter((p) => p.slotId !== slotId));
      return;
    }
    const demand = pickingOrderDemand?.get(batch.skuId);
    if (dispatchMode !== 'market' && (demand === undefined || demand <= selectedQty)) {
      setToast({
        text:
          demand === undefined ? '所选订单没有这项商品' : '该商品已配齐，可先调减已选货箱的数量',
        bad: true,
      });
      return;
    }
    const qty =
      demand && demand > selectedQty
        ? Math.min(batch.quantity, demand - selectedQty)
        : dispatchMode === 'market'
          ? batch.quantity
          : 1;
    setPicks([...picks, { slotId, quantity: qty }]);
  }

  function handleDispatchSubmit() {
    if (!outboundAction || !outboundPreview?.ok) return;
    if (act(outboundAction)) {
      clearPicks();
      if (dispatchMode === 'batch') setBatchOrderIds([]);
      if (dispatchMode === 'order' && selectedOrder) {
        const nextOrder = openOrders.find((o) => o.id !== selectedOrder.id);
        setSelectedOrderId(nextOrder?.id);
      }
    }
  }

  // 计算当前在世界地面画出的虚线路线
  const { routePoints, routeValid } = useMemo(() => {
    if (pickingActive && outboundPreview?.ok) {
      return {
        routePoints:
          (outboundPreview.routing === 's-shape' &&
            outboundPreview.tripPath.some((p) => p.y === REAR_CROSS_AISLE_Y)) ||
          !picks.length
            ? routeToWorldPoints(outboundPreview.tripPath)
            : buildSlotPreviewRoute(picks.map((p) => p.slotId)),
        routeValid: true,
      };
    }
    if (heldBatch && activePutawaySlot && putawayPreview?.ok) {
      return {
        routePoints: buildSlotPreviewRoute([activePutawaySlot]),
        routeValid: true,
      };
    }
    return { routePoints: [] as Point[], routeValid: false };
  }, [pickingActive, outboundPreview, picks, heldBatch, activePutawaySlot, putawayPreview]);

  const statusText = [toast.text, issue].filter(Boolean).join(' · ');

  // 左下角今日待办清单
  const todoLines = useMemo(() => {
    if (park.phase === 'morning') {
      return [
        wh.staging.length > 0
          ? `点底部货箱直接摆上高亮货架（剩 ${wh.staging.length} 批）`
          : '早间月台已清空，可先去急单公告板看货单',
        '走去院子公告板查看今日急单并进入暗标',
        '提示：可走近按 E，也可直接点实景货格',
      ];
    }
    if (park.phase === 'bidding') {
      return [
        '前往院子「急单公告板」拆项提交密封报价',
        '若运力紧张，也可在公告板放弃暗标留车等邻居求助',
      ];
    }
    if (park.phase === 'dispatch') {
      return [
        openOrders.length > 0
          ? `点击下方「按单出库拣货」直接点亮起的货箱装车（剩 ${openOrders.length} 单）`
          : '今日客户工单已全发运，可回办公桌结账',
        '缺车/缺货可去「外租亭」或向「B 仓协商窗」敲窗谈合作',
      ];
    }
    return ['回「A 仓办公桌」查看当日流水与季评', '提交晚间提前期订货，点击打烊进入明天'];
  }, [park.phase, wh.staging.length, openOrders.length]);

  return (
    <main className="park-app" data-routing={pickingActive ? routing : undefined}>
      <ParkScene
        state={state}
        night={light === 'night'}
        overlay={overlay}
        open={openStation}
        deskVisit={deskVisit}
        heldBatch={heldBatch}
        heldQuantity={heldQty}
        hoveredSlot={hoveredSlot}
        onHoverSlot={setHoveredSlot}
        putawayPreview={putawayPreview}
        onNearSlotChange={setNearSlotId}
        onPutawaySlot={handlePutawaySlot}
        pickingActive={pickingActive}
        moveSource={moveSource}
        onMoveSlot={heatActive ? selectMoveSlot : undefined}
        pickingOrderDemand={pickingOrderDemand}
        pickedSlots={picks}
        recommendedSlotIds={recommendedSlotIds}
        onPickSlot={handlePickSlot}
        routePoints={routePoints}
        routeValid={routeValid}
        sim={sim}
        onDismissDispatch={dismissDispatch}
        onHoldBatch={(id) => {
          const b = wh.staging.find((b) => b.batchId === id);
          if (overlay === null && b) {
            setHeldBatchId(id);
            setHeldQty(Math.min(b.quantity, SKUS[b.skuId].slotCapacity));
          }
        }}
      />

      {/* 右上角紧凑星露谷暖木状态盒 */}
      <aside className="hud-corner" aria-label="园区状态总览">
        <div className="hud-card">
          <div className="hud-row-top">
            <strong className="hud-day-title">
              第 {state.day} 天 · 周{'日一二三四五六'[state.day % 7]}
            </strong>
            <span className={'hud-phase-pill ' + light}>
              {light === 'day' ? '☀ 白昼' : '☾ 夜间'} · {phases[park.phase]}
            </span>
          </div>
          <div className="hud-row-stats">
            <div>
              <small>现金</small>
              <b>{money(wh.cash)}</b>
            </div>
            <div>
              <small>运力</small>
              <b>
                {cap - fleet.usedWorkloadSlots}/{cap} 格
              </b>
            </div>
          </div>
          <div className="hud-weather" aria-label="室外天气与湿度">
            <span>
              今日 {weatherLabels[park.weather]} {OUTDOOR_HUMIDITY[park.weather]}%
            </span>
            <span>
              明日 {weatherLabels[park.tomorrowWeather]} {OUTDOOR_HUMIDITY[park.tomorrowWeather]}%
            </span>
          </div>
          <details className="hud-humidity">
            <summary className={humid ? 'humidity-alert' : ''}>
              {humid ? '⚠ 超湿' : '库内湿度'} {park.humidity.player}% ·{' '}
              {park.ventilation.player === 'seal' ? '密封' : '通风'}
            </summary>
            <fieldset disabled={!canHandleStock} aria-label="A 仓湿度调控">
              {(['ventilate', 'seal'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={park.ventilation.player === mode}
                  onClick={() => act({ type: 'SET_VENTILATION', payload: { mode } })}
                >
                  {mode === 'ventilate' ? '通风' : '密封'}
                </button>
              ))}
              <button type="button" onClick={() => act({ type: 'APPLY_DESICCANT', payload: {} })}>
                生石灰 -{DESICCANT.reduction}% · {money(DESICCANT.fee)}
              </button>
            </fieldset>
            {!canHandleStock && <small>早间或发运时可调控</small>}
          </details>
          {overlay === null && canHandleStock && (
            <div className="slotting-toolbar">
              <button
                type="button"
                aria-pressed={heatActive}
                onClick={() => {
                  setHeldBatchId(null);
                  setHeatOn(!heatActive);
                }}
              >
                EIQ 热力 / 移库
              </button>
              {heatActive &&
                (moveSource ? (
                  <label>
                    {moveSource} → 点目标格{' '}
                    <Quantity
                      label="移库件数"
                      max={wh.slots[moveSource].batch?.quantity}
                      value={moveQty}
                      change={setMoveQty}
                    />
                  </label>
                ) : (
                  <small>点选有货的源格</small>
                ))}
            </div>
          )}
          <div className="hud-row-actions">
            <button type="button" onClick={() => openDesk(3)} title="本页持有写入权，点击管理存档">
              本页经营
            </button>
            <button type="button" onClick={() => openDesk(0)}>
              账簿
            </button>
            <button type="button" onClick={() => openDesk(2)}>
              28天季评
            </button>
            <button type="button" onClick={() => setOverlay('guide')}>
              操作
            </button>
          </div>
        </div>
      </aside>

      {statusText && (
        <div
          className={'hud-toast ' + (toast.bad || issue ? 'bad' : '')}
          role="status"
          onClick={() => setToast({ text: '', bad: false })}
          title={statusText}
        >
          {statusText}
        </div>
      )}

      {/* 左下角今日待办便利贴 */}
      {overlay !== 'dispatch' && overlay !== 'neighbor' && (
        <aside className="todo-note" aria-label="今日待办">
          <div className="todo-title">★ 今日待办 · {phaseTitles[park.phase]}</div>
          <ul>
            {todoLines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </aside>
      )}

      {/* 底部星露谷式 6 格手持货箱热键栏 + 一键叉车理货 / 出库切换 */}
      {overlay === null && (
        <section className="hotbar-dock" aria-label="月台暂存货箱热键栏">
          {heldBatch && (
            <div className="hotbar-carry-bar">
              <span>
                已抱起 <b>{SKUS[heldBatch.skuId].name}</b>（剩 {heldBatch.quantity} 件）
              </span>
              <label>
                上架数量
                <Quantity
                  label="上架数量"
                  max={
                    activePutawaySlot
                      ? Math.min(
                          heldBatch.quantity,
                          slotEffectiveCapacity(
                            state,
                            'player',
                            activePutawaySlot,
                            heldBatch.skuId,
                          ),
                        )
                      : heldBatch.quantity
                  }
                  value={heldQty}
                  change={setHeldQty}
                />
              </label>
              {!park.lotQuality[heldBatch.batchId]?.inspected &&
                (park.phase === 'morning' || park.phase === 'dispatch') &&
                (['sample', 'full'] as const).map((mode) => (
                  <button
                    type="button"
                    key={mode}
                    onClick={() =>
                      act({ type: 'INSPECT_BATCH', payload: { batchId: heldBatch.batchId, mode } })
                    }
                  >
                    {mode === 'sample' ? '抽检' : '全检'} ¥{INSPECTION_FEES[mode]}
                  </button>
                ))}
              <button type="button" onClick={() => setHeldBatchId(null)}>
                放下
              </button>
            </div>
          )}

          <div className="hotbar-frame">
            <div className="hotbar-slots">
              {Array.from({ length: 6 }, (_, idx) => {
                const batch = wh.staging[idx];
                const active = !!batch && heldBatchId === batch.batchId;
                const risk = batch && manifestWarning(park.lotQuality[batch.batchId]);
                const expiring = batch?.remainingDays === 1;
                return (
                  <button
                    key={idx}
                    type="button"
                    disabled={!batch}
                    className={[
                      'hotbar-slot',
                      batch ? 'filled' : 'empty',
                      active ? 'active' : '',
                      expiring ? 'expiring' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    aria-pressed={active}
                    onClick={() => toggleHoldBatch(idx)}
                    title={
                      batch
                        ? `[${idx + 1}] ${SKUS[batch.skuId].name} ×${batch.quantity}`
                        : `空栏位 ${idx + 1}`
                    }
                  >
                    <span className="hotbar-num">{idx + 1}</span>
                    {batch && (
                      <>
                        <img src={art('sku-' + batch.skuId)} alt="" draggable={false} />
                        {risk && <span className="manifest-risk">{risk}</span>}
                        <span className="hotbar-label">
                          {SKUS[batch.skuId].name.slice(-2)}×{batch.quantity}
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>

            {wh.staging.length > 0 && (park.phase === 'morning' || park.phase === 'dispatch') && (
              <button
                type="button"
                className="hotbar-action-btn primary"
                onClick={() => {
                  if (act({ type: 'QUICK_PUTAWAY', payload: {} })) {
                    setHeldBatchId(null);
                  }
                }}
              >
                <strong>一键叉车理货</strong>
                <small>点货架手动摆 · 或派叉车代劳</small>
              </button>
            )}
            {park.phase === 'dispatch' ? (
              <button
                type="button"
                className="hotbar-action-btn primary"
                onClick={() => {
                  setHeldBatchId(null);
                  changeDispatchMode('order');
                  setOverlay('dispatch');
                }}
              >
                <strong>按单出库拣货 ({openOrders.length})</strong>
                <small>点击实景货箱 · 派叉车装车发运</small>
              </button>
            ) : park.phase === 'morning' ? (
              !wh.staging.length && (
                <button
                  type="button"
                  className="hotbar-action-btn primary"
                  onClick={() => setOverlay('bulletin')}
                >
                  <strong>前往急单公告板</strong>
                  <small>月台已清空 · 看今日急单进入暗标</small>
                </button>
              )
            ) : park.phase === 'bidding' ? (
              <button
                type="button"
                className="hotbar-action-btn"
                onClick={() => setOverlay('bulletin')}
              >
                <strong>急单公告板暗标</strong>
                <small>点击拆项报价或放弃留车</small>
              </button>
            ) : (
              <button type="button" className="hotbar-action-btn" onClick={() => openDesk(0)}>
                <strong>回办公桌结账打烊</strong>
                <small>查看流水 · 晚间订货</small>
              </button>
            )}
          </div>
        </section>
      )}

      {/* 右侧停靠窄幅木质工单夹板（白天实景拣货 / 自由市场） */}
      {overlay === 'dispatch' && (
        <DispatchClipboard
          state={state}
          mode={dispatchMode}
          onModeChange={changeDispatchMode}
          orders={openOrders}
          selectedOrder={selectedOrder}
          selectedBatchOrders={selectedBatchOrders}
          onToggleBatchOrder={toggleBatchOrder}
          demand={pickingOrderDemand}
          pickedBySku={selectedQuantities}
          preview={outboundPreview}
          onSelectOrder={selectOrder}
          fifoOn={fifoOn}
          onToggleFifo={setFifoOn}
          picks={picks}
          routing={routing}
          onRoutingChange={setRouting}
          stagingPicks={stagingPicks}
          onStagingQty={(batchId, quantity) =>
            setStagingPicks((prev) => [
              ...prev.filter((pick) => pick.batchId !== batchId),
              ...(quantity ? [{ batchId, quantity }] : []),
            ])
          }
          onChangePickQty={(slotId, quantity) =>
            setPicks((prev) => prev.map((p) => (p.slotId === slotId ? { ...p, quantity } : p)))
          }
          onRemovePick={(slotId) => setPicks((prev) => prev.filter((p) => p.slotId !== slotId))}
          onClearPicks={clearPicks}
          onDispatch={handleDispatchSubmit}
          onClose={() => {
            clearPicks();
            setOverlay(null);
          }}
        />
      )}

      {/* 底部星露谷式 B 仓 RPG 像素立绘对话框 */}
      {overlay === 'neighbor' && (
        <NeighborModal state={state} act={act} close={() => setOverlay(null)} />
      )}

      {/* 软木板海报 / 外租亭 / 办公桌账簿 / 操作说明弹窗 */}
      {(overlay === 'bulletin' ||
        overlay === 'rental' ||
        overlay === 'desk' ||
        overlay === 'guide') && (
        <Dialog title={modalTitles[overlay]} variant={modalVariants[overlay]} close={closeOverlay}>
          {overlay === 'bulletin' && <BulletinModal state={state} act={act} />}
          {overlay === 'rental' && (
            <RentalMarketModal
              state={state}
              act={act}
              openMarketDispatch={() => {
                setDispatchMode('market');
                clearPicks();
                setOverlay('dispatch');
              }}
            />
          )}
          {overlay === 'desk' && (
            <OfficeDeskModal
              state={state}
              act={act}
              initialTab={deskTab}
              saveControls={controls}
              exportData={(current?: PerformanceReport) =>
                downloadJson(
                  '禾仓-实验-' + file.seed + '-第' + state.day + '天.json',
                  JSON.stringify(
                    {
                      seed: file.seed,
                      personality: park.neighbor.personality,
                      day: state.day,
                      phase: park.phase,
                      actions: state.actionLog,
                      ledgers: park.ledgers.player,
                      reports: park.reports,
                      current,
                    },
                    null,
                    2,
                  ),
                )
              }
              openDispatch={() => {
                setDispatchMode('order');
                clearPicks();
                setOverlay('dispatch');
              }}
            />
          )}
          {overlay === 'guide' && (
            <>
              <p>
                点击园区地面或货架即可平滑走到面前。支持 WASD /
                方向键移动（斜撞自动贴边滑行）、滚轮缩放大地图、数字键 <kbd>1</kbd>–<kbd>6</kbd>{' '}
                拿起热键栏货箱、靠近货格或站点按 <kbd>E</kbd> 交互，按 <kbd>Esc</kbd>{' '}
                收起面板或放下货箱。
              </p>
              <ol className="guide">
                <li>
                  <b>早间收货</b> 点底部热键栏货箱再点击实景空货格（或走进过道按
                  E）上架；也可以点「一键叉车理货」看叉车自动穿梭摆架。
                </li>
                <li>
                  <b>上午暗标</b>{' '}
                  去院子软木板急单公告板查看封顶价与运力，手填货品与发运服务报价并盖章投出。
                </li>
                <li>
                  <b>白天发运</b>{' '}
                  打开「按单出库拣货」停靠右侧工单夹板，直接点左侧像素货架货箱加入路线，再派叉车进过道铲货装车。缺货或缺车时去外租亭或向
                  B 仓敲窗协商。选「波次合单」可把 2～3 单合成一趟，夹板会对比加上分拣费后是否划算。
                </li>
                <li>
                  <b>晚间订货</b>{' '}
                  回办公桌发车结账，查看流水与五维评估，安排标准采购后打烊进入下一天。
                </li>
              </ol>
            </>
          )}
          {statusText && (
            <div className={'status-line ' + (toast.bad || issue ? 'bad' : '')} role="status">
              {statusText}
            </div>
          )}
        </Dialog>
      )}
    </main>
  );
}
