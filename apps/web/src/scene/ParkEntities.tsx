import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  calculateFleetFees,
  LAYOUT,
  SKUS,
  type InventoryBatch,
  type NeighborObservation,
  type Pick,
  type Point,
  type RackType,
  type SkuId,
  type SlotId,
} from '@storage/game-core';
import {
  art,
  type ForkliftMission,
  type ParkGame,
  type PutawayResult,
  type WorldPopup,
} from '../parkUi';
import { money } from '../ui';
import { SLOT_WORLD_MAP } from './parkWorld';

export function Sprite({
  name,
  x,
  y,
  w,
  h,
  label = '',
  className = '',
  zIndex,
}: {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  className?: string;
  zIndex?: number;
}) {
  return (
    <img
      className={'sprite ' + className}
      src={art(name)}
      draggable={false}
      alt={label}
      style={{ left: x, top: y, width: w, height: h, zIndex }}
    />
  );
}

const sections: RackType[] = ['ambient', 'chilled', 'heavy'];

const lights = [
  [100, 355, 144, '#ffbc56'],
  [1082, 265, 120, '#ffd679'],
  [416, 175, 158, '#a8ecff'],
  [834, 96, 130, '#ffd181'],
  [822, 412, 168, '#ffbc51'],
  [1112, 455, 126, '#ffd276'],
  [706, 232, 67, '#8affb4'],
  [1192, 34, 67, '#8affb4'],
] as const;

export function NightLights() {
  return (
    <div className="night-lights" aria-hidden="true">
      {lights.map(([x, y, size, tint]) => (
        <i
          key={x}
          style={{ left: x, top: y, width: size, height: size, '--tint': tint } as CSSProperties}
        />
      ))}
    </div>
  );
}

function ColdRoomCutaway() {
  return (
    <div className="cold-room-cutaway" aria-hidden="true">
      <div className="cold-room-header">
        <span className="cold-led" />
        <strong>4°C 冷藏库</strong>
        <span className="cold-frost">B-1</span>
      </div>
      <div className="cold-room-glass">
        <div className="cold-rack-grid">
          {Array.from({ length: 6 }, (_, idx) => (
            <div key={idx} className="cold-cell-frame" />
          ))}
        </div>
        <div className="cold-door-mist" />
      </div>
    </div>
  );
}

function AnimatedForklift({
  mission,
  onPopup,
  onDone,
}: {
  mission: ForkliftMission;
  onPopup: (popup: WorldPopup) => void;
  onDone: (id: string) => void;
}) {
  const [pos, setPos] = useState<Point>(() => mission.stops[0] ?? { x: 480, y: 400 });
  const [facingLeft, setFacingLeft] = useState(false);
  const [carrySku, setCarrySku] = useState<SkuId | null>(mission.stops[0]?.carrySku ?? null);
  const onPopupRef = useRef(onPopup);
  const onDoneRef = useRef(onDone);
  onPopupRef.current = onPopup;
  onDoneRef.current = onDone;

  useEffect(() => {
    const stops = mission.stops;
    if (stops.length === 0) {
      onDoneRef.current(mission.id);
      return;
    }
    const first = stops[0]!;
    setPos({ x: first.x, y: first.y });
    setCarrySku(first.carrySku ?? null);
    if (first.popupText) {
      onPopupRef.current({
        id: `${mission.id}-0`,
        x: first.x,
        y: first.y - 54,
        text: first.popupText,
        tone: 'gold',
      });
    }
    if (stops.length === 1) {
      const t = window.setTimeout(() => onDoneRef.current(mission.id), 450);
      return () => clearTimeout(t);
    }

    let segmentIndex = 0;
    let progress = 0;
    let lastTime = 0;
    let raf = 0;
    const speed = mission.speed ?? 235;

    function step(time: number) {
      const dt = lastTime ? Math.min((time - lastTime) / 1000, 0.05) : 0;
      lastTime = time;

      const from = stops[segmentIndex]!;
      const to = stops[segmentIndex + 1]!;
      const segLen = Math.hypot(to.x - from.x, to.y - from.y);

      if (Math.abs(to.x - from.x) > 4) {
        setFacingLeft(to.x < from.x);
      }

      if (segLen <= 1) {
        progress = 1;
      } else {
        progress += (speed * dt) / segLen;
      }

      if (progress >= 1) {
        setPos({ x: to.x, y: to.y });
        if (to.carrySku !== undefined) {
          setCarrySku(to.carrySku);
        }
        if (to.popupText) {
          onPopupRef.current({
            id: `${mission.id}-${segmentIndex + 1}`,
            x: to.x,
            y: to.y - 58,
            text: to.popupText,
            tone: to.popupText.startsWith('+') ? 'gold' : 'good',
          });
        }
        segmentIndex += 1;
        progress = 0;
        if (segmentIndex >= stops.length - 1) {
          onDoneRef.current(mission.id);
          return;
        }
      } else {
        setPos({
          x: from.x + (to.x - from.x) * progress,
          y: from.y + (to.y - from.y) * progress,
        });
      }

      raf = requestAnimationFrame(step);
    }

    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [mission]);

  const w = 96;
  const h = 84;
  return (
    <div
      className="active-forklift"
      style={{
        left: pos.x - w / 2,
        top: pos.y - h + 14,
        width: w,
        height: h,
        zIndex: Math.round(pos.y),
        transform: facingLeft ? 'scaleX(-1)' : undefined,
      }}
      aria-hidden="true"
    >
      <img className="active-forklift-body" src={art(mission.sprite)} alt="" draggable={false} />
      {carrySku && (
        <img
          className="active-forklift-cargo"
          src={art('sku-' + carrySku)}
          alt=""
          draggable={false}
        />
      )}
    </div>
  );
}

export interface ParkEntitiesProps {
  state: ParkGame;
  obs: NeighborObservation;
  heldBatch: InventoryBatch | null;
  heldQuantity: number;
  nearSlotId: SlotId | null;
  putawayPreview: PutawayResult | null;
  hoveredSlot: SlotId | null;
  onHoverSlot: (slotId: SlotId | null) => void;
  onSlotClick: (slotId: SlotId) => void;
  pickingActive: boolean;
  pickingOrderDemand?: ReadonlyMap<SkuId, number>;
  pickedSlots: readonly Pick[];
  recommendedSlotIds: ReadonlySet<SlotId>;
  routePoints: readonly Point[];
  routeValid: boolean;
  missions: readonly ForkliftMission[];
  onMissionDone: (id: string) => void;
}

function buildDistinctSegments(
  points: readonly Point[],
): { x1: number; y1: number; x2: number; y2: number }[] {
  // 先把折线打断在所有交点坐标上，再去重无向小段，确保往返重叠路线也保持清晰虚线
  const xs = [...new Set(points.map((p) => p.x))];
  const ys = [...new Set(points.map((p) => p.y))];
  const seen = new Set<string>();
  const segments: { x1: number; y1: number; x2: number; y2: number }[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (a.x === b.x) {
      const lo = Math.min(a.y, b.y);
      const hi = Math.max(a.y, b.y);
      const cuts = ys.filter((y) => y >= lo && y <= hi).sort((u, v) => u - v);
      for (let k = 0; k < cuts.length - 1; k++) {
        const key = `V:${a.x}:${cuts[k]}:${cuts[k + 1]}`;
        if (!seen.has(key)) {
          seen.add(key);
          segments.push({ x1: a.x, y1: cuts[k]!, x2: a.x, y2: cuts[k + 1]! });
        }
      }
    } else if (a.y === b.y) {
      const lo = Math.min(a.x, b.x);
      const hi = Math.max(a.x, b.x);
      const cuts = xs.filter((x) => x >= lo && x <= hi).sort((u, v) => u - v);
      for (let k = 0; k < cuts.length - 1; k++) {
        const key = `H:${a.y}:${cuts[k]}:${cuts[k + 1]}`;
        if (!seen.has(key)) {
          seen.add(key);
          segments.push({ x1: cuts[k]!, y1: a.y, x2: cuts[k + 1]!, y2: a.y });
        }
      }
    } else {
      const forward = a.x < b.x || (a.x === b.x && a.y <= b.y);
      const p1 = forward ? a : b;
      const p2 = forward ? b : a;
      const key = `D:${p1.x},${p1.y}:${p2.x},${p2.y}`;
      if (!seen.has(key)) {
        seen.add(key);
        segments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
      }
    }
  }
  return segments;
}

export const ParkEntities = memo(function ParkEntities({
  state,
  obs,
  heldBatch,
  nearSlotId,
  putawayPreview,
  hoveredSlot,
  onHoverSlot,
  onSlotClick,
  pickingActive,
  pickingOrderDemand,
  pickedSlots,
  recommendedSlotIds,
  routePoints,
  routeValid,
  missions,
  onMissionDone,
}: ParkEntitiesProps) {
  const wh = state.warehouses.player!;
  const { park } = state;
  const fleet = park.fleets.player;
  const { workingOwned } = calculateFleetFees(fleet);

  // 检测货格前后变化，触发实景出现/消失动效和世界飘字
  const prevSlotsRef = useRef<Record<
    string,
    { batchId: string; qty: number; skuId: SkuId }
  > | null>(null);
  const [slotFx, setSlotFx] = useState<Record<string, 'added' | 'removed'>>({});
  const [popups, setPopups] = useState<WorldPopup[]>([]);

  const pushPopup = (popup: WorldPopup) => {
    setPopups((prev) => [...prev.slice(-6), popup]);
    window.setTimeout(() => {
      setPopups((prev) => prev.filter((p) => p.id !== popup.id));
    }, 1650);
  };

  useEffect(() => {
    const nextSnap: Record<string, { batchId: string; qty: number; skuId: SkuId }> = {};
    for (const layout of LAYOUT) {
      const b = wh.slots[layout.id].batch;
      if (b) nextSnap[layout.id] = { batchId: b.batchId, qty: b.quantity, skuId: b.skuId };
    }

    const prevSnap = prevSlotsRef.current;
    prevSlotsRef.current = nextSnap;
    if (!prevSnap) return;

    const fxUpdates: Record<string, 'added' | 'removed'> = {};
    const newPopups: WorldPopup[] = [];
    const now = Date.now();

    for (const layout of LAYOUT) {
      const id = layout.id;
      const before = prevSnap[id];
      const after = nextSnap[id];
      const meta = SLOT_WORLD_MAP[id];

      if (!before && after) {
        fxUpdates[id] = 'added';
        newPopups.push({
          id: `${now}-${id}-in`,
          x: meta.cx,
          y: meta.y - 6,
          text: `+${after.qty} ${SKUS[after.skuId].name}!`,
          tone: 'good',
        });
      } else if (before && !after) {
        fxUpdates[id] = 'removed';
        newPopups.push({
          id: `${now}-${id}-out`,
          x: meta.cx,
          y: meta.y - 6,
          text: `-${before.qty} 已铲出`,
          tone: 'gold',
        });
      } else if (before && after && before.qty !== after.qty) {
        const diff = after.qty - before.qty;
        fxUpdates[id] = diff > 0 ? 'added' : 'removed';
        newPopups.push({
          id: `${now}-${id}-chg`,
          x: meta.cx,
          y: meta.y - 6,
          text: diff > 0 ? `+${diff} ${SKUS[after.skuId].name}` : `${diff} 已拣出`,
          tone: diff > 0 ? 'good' : 'gold',
        });
      }
    }

    if (Object.keys(fxUpdates).length > 0) {
      setSlotFx((prev) => ({ ...prev, ...fxUpdates }));
      window.setTimeout(() => {
        setSlotFx((prev) => {
          const copy = { ...prev };
          for (const k of Object.keys(fxUpdates)) delete copy[k];
          return copy;
        });
      }, 650);
    }
    for (const p of newPopups) {
      pushPopup(p);
    }
  }, [wh.slots]);

  const activePutawaySlot = heldBatch ? (hoveredSlot ?? nearSlotId) : null;
  const activeOwnedMissionCount = missions.filter((m) => m.sprite === 'forklift').length;
  const activeRentalMissionCount = missions.filter((m) => m.sprite === 'forklift-rental').length;

  return (
    <>
      {/* 透明剖面 4°C 冷藏库 */}
      <ColdRoomCutaway />

      {/* 地面 Return Routing 虚线路径（去重线段，避免往返叠成实线） */}
      {routePoints.length > 1 && (
        <svg
          className={'world-route-svg ' + (routeValid ? 'valid' : 'invalid')}
          viewBox="0 0 1420 768"
          aria-hidden="true"
        >
          {buildDistinctSegments(routePoints).map((seg, i) => (
            <line
              key={'out-' + i}
              className="route-outline"
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
            />
          ))}
          {buildDistinctSegments(routePoints).map((seg, i) => (
            <line
              key={'dash-' + i}
              className="route-dash"
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
            />
          ))}
          {routePoints.map((p, idx) => (
            <circle
              key={idx}
              cx={p.x}
              cy={p.y}
              r={idx === 0 || idx === routePoints.length - 1 ? 5.5 : 3.5}
            />
          ))}
        </svg>
      )}

      {/* 24 格大尺寸实景货架与交互层 */}
      {LAYOUT.map((layout) => {
        const meta = SLOT_WORLD_MAP[layout.id];
        const slot = wh.slots[layout.id];
        const batch = slot.batch;
        const pick = pickedSlots.find((p) => p.slotId === layout.id);
        const isRecommended = pickingActive && recommendedSlotIds.has(layout.id);
        const isDemandMatch =
          pickingActive &&
          !!batch &&
          (!pickingOrderDemand || (pickingOrderDemand.get(batch.skuId) ?? 0) > 0);
        const isTargetPutaway = activePutawaySlot === layout.id;
        const putawayOk = isTargetPutaway && putawayPreview?.ok;
        const putawayBad = isTargetPutaway && putawayPreview && !putawayPreview.ok;
        const fx = slotFx[layout.id];
        const isExpiring = batch?.remainingDays === 1;

        const classes = [
          'world-slot',
          layout.rackType,
          batch ? 'occupied' : 'vacant',
          heldBatch ? 'putaway-mode' : '',
          pickingActive && batch ? 'pick-mode' : '',
          isTargetPutaway ? 'target-focus' : '',
          putawayOk ? 'slot-legal' : '',
          putawayBad ? 'slot-illegal' : '',
          pick ? 'slot-picked' : '',
          isDemandMatch ? 'slot-match' : '',
          isRecommended ? 'slot-fifo' : '',
          isExpiring ? 'slot-expiring' : '',
          fx ? `slot-fx-${fx}` : '',
        ]
          .filter(Boolean)
          .join(' ');

        const boxSize = layout.rackType === 'chilled' ? 44 : layout.id.startsWith('A-1') ? 32 : 40;

        return (
          <button
            key={layout.id}
            type="button"
            className={classes}
            style={{ left: meta.x, top: meta.y, width: meta.w, height: meta.h }}
            aria-label={
              batch
                ? `${layout.id} ${SKUS[batch.skuId].name} × ${batch.quantity}`
                : `${layout.id} 空货位`
            }
            onMouseEnter={() => onHoverSlot(layout.id)}
            onMouseLeave={() => onHoverSlot(null)}
            onClick={(e) => {
              e.stopPropagation();
              onSlotClick(layout.id);
            }}
          >
            {batch && (
              <div className="slot-crate-wrap">
                <img
                  className={'slot-crate ' + (isExpiring ? 'expiry' : '')}
                  src={art('sku-' + batch.skuId)}
                  alt=""
                  draggable={false}
                  style={{ width: boxSize, height: boxSize }}
                />
                <span className={'slot-qty-badge ' + (isExpiring ? 'urgent' : '')}>
                  ×{batch.quantity}
                  {isExpiring ? ' 1天!' : ''}
                </span>
              </div>
            )}

            {isRecommended && (
              <span className="slot-fifo-star" title="FIFO / FEFO 推荐优先出库">
                ★
              </span>
            )}

            {pick && <span className="slot-pick-tag">拣×{pick.quantity}</span>}

            {isTargetPutaway && putawayPreview && (
              <span className={'slot-tip-bubble ' + (putawayPreview.ok ? 'ok' : 'bad')}>
                {putawayPreview.ok
                  ? `${layout.id} · 往返 ${putawayPreview.steps} 步 · ${money(putawayPreview.fee)} [点击 / E]`
                  : `${layout.id} · ${putawayPreview.error.message}`}
              </span>
            )}
          </button>
        );
      })}

      {/* 月台暂存托盘堆垛（按脚底 y 排序） */}
      {wh.staging.slice(0, 6).map((b, i) => {
        const y = 384 + Math.floor(i / 3) * 22;
        const isExpiring = b.remainingDays === 1;
        return (
          <div
            key={b.batchId}
            className={
              'staging-world-crate ' + (heldBatch?.batchId === b.batchId ? 'selected' : '')
            }
            style={{ left: 438 + (i % 3) * 52, top: y, zIndex: y + 36 }}
          >
            <img
              className={isExpiring ? 'expiry' : ''}
              src={art('sku-' + b.skuId)}
              alt={'暂存 ' + SKUS[b.skuId].name + ' × ' + b.quantity}
              draggable={false}
            />
            <span className={'slot-qty-badge ' + (isExpiring ? 'urgent' : '')}>×{b.quantity}</span>
          </div>
        );
      })}
      {wh.staging.length > 6 && (
        <b className="world-count" style={{ left: 568, top: 416, zIndex: 430 }}>
          +{wh.staging.length - 6}
        </b>
      )}

      {/* 静态自备叉车（根据动画占用情况隐藏正在跑任务的台数，防止出现分身） */}
      {Array.from({ length: fleet.ownedCount }, (_, i) => {
        const lent = i < fleet.lentToNeighbor;
        const work = !lent && i < workingOwned;
        if (work && activeOwnedMissionCount > 0 && i === 0) return null;
        const x = lent ? 1190 + 100 * i : work ? 344 + (i % 2) * 140 : 66 + 168 * i;
        const y = lent ? 390 : work ? 244 : 468;
        const w = work ? 94 : 112;
        const h = work ? 82 : 98;
        return (
          <Sprite
            key={i}
            name="forklift"
            label={lent ? '自备车借出' : work ? '作业中' : '自备车停泊'}
            x={x}
            y={y}
            w={w}
            h={h}
            zIndex={Math.round(y + h - 12)}
            className="fleet-vehicle"
          />
        );
      })}

      {/* 公共外租叉车 */}
      {!(fleet.publicRented > 0 && activeRentalMissionCount > 0) && (
        <Sprite
          name="forklift-rental"
          x={fleet.publicRented ? 562 : 774}
          y={fleet.publicRented ? 242 : 396}
          w={fleet.publicRented ? 86 : 94}
          h={fleet.publicRented ? 78 : 88}
          zIndex={fleet.publicRented ? 306 : 480}
          className="fleet-vehicle"
          label={'公共外租车 · 已租 ' + fleet.publicRented + ' 台'}
        />
      )}
      {fleet.publicRented > 1 && (
        <b className="world-count" style={{ left: 618, top: 244, zIndex: 310 }}>
          ×{fleet.publicRented}
        </b>
      )}

      {/* 活跃行驶中的叉车任务 */}
      {missions.map((mission) => (
        <AnimatedForklift
          key={mission.id}
          mission={mission}
          onPopup={pushPopup}
          onDone={onMissionDone}
        />
      ))}

      {/* 早晚月台泊车与防溜车轮挡安全锥 */}
      {(park.phase === 'morning' || park.phase === 'evening') && (
        <>
          <Sprite name="truck" x={416} y={616} w={206} h={132} zIndex={740} label="月台泊车" />
          <Sprite
            name="wheel-chock-cone"
            x={554}
            y={718}
            w={60}
            h={44}
            zIndex={755}
            label="防溜车轮挡与安全锥"
          />
        </>
      )}

      {/* B 仓闲置叉车 */}
      {Array.from({ length: obs.idleForklifts }, (_, i) => (
        <Sprite
          key={i}
          name="forklift-neighbor"
          x={1194 + 114 * i}
          y={300}
          w={84}
          h={78}
          zIndex={368}
          label="B 仓闲车"
        />
      ))}

      {/* B 仓货架占用可视 */}
      {sections.map((kind, row) => {
        const group = obs.rackFill[kind];
        return Array.from({ length: group.occupied }, (_, i) => (
          <Sprite
            key={kind + i}
            name={'sku-' + ['drink', 'milk', 'oil'][row]}
            x={1064 + i * (300 / group.total)}
            y={40 + row * 65}
            w={30}
            h={32}
            zIndex={40 + row * 65 + 32}
            className={group.expiringFresh && i === 0 ? 'expiry' : ''}
            label="邻仓货架占用"
          />
        ));
      })}

      {/* B 仓老板与动态神态气泡 */}
      <Sprite
        name={'boss-' + park.neighbor.personality}
        x={1064}
        y={232}
        w={74}
        h={103}
        zIndex={330}
        label="邻仓老板"
      />
      <Sprite
        name={
          'bubble-' +
          (obs.activeRequest
            ? 'help'
            : { friendly: 'happy', neutral: 'neutral', cold: 'angry' }[obs.mood])
        }
        x={1128}
        y={372}
        w={45}
        h={43}
        zIndex={420}
        className={obs.activeRequest ? 'request-bubble' : ''}
        label="邻仓神态与求助"
      />

      {/* 世界操作反馈飘字 */}
      {popups.map((p) => (
        <div
          key={p.id}
          className={'world-popup ' + (p.tone ?? 'gold')}
          style={{ left: p.x, top: p.y, zIndex: 900 }}
          aria-hidden="true"
        >
          {p.text}
        </div>
      ))}
    </>
  );
});
