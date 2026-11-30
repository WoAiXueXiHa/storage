import { memo, useMemo, type CSSProperties } from 'react';
import {
  LAYOUT,
  analyzeEiqSlotting,
  hasSecondTier,
  PARK_ECONOMY,
  SKUS,
  type FleetDayState,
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
  manifestWarning,
  type ParkGame,
  type PutawayResult,
  type WorldPopup,
} from '../parkUi';
import {
  FORKLIFT_W,
  FORKLIFT_H,
  MIN_VEHICLE_SEP,
  BAY_TEMP_1,
  BAY_LENT_0,
  BAY_LENT_1,
  type fleetRenderSnapshot,
  type getProjectedSlot,
} from './fleetTraffic';
import { money, warningText } from '../ui';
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

export function FleetSprites({
  vehicles,
  fleet,
  phase,
  neighborIdle,
}: {
  vehicles: ReturnType<typeof fleetRenderSnapshot>;
  fleet: FleetDayState;
  phase: ParkGame['park']['phase'];
  neighborIdle: number;
}) {
  const rented = fleet.publicRented;
  const clear = (p: Point) =>
    vehicles.every((v) => Math.hypot(v.pos.x - p.x, v.pos.y - p.y) >= MIN_VEHICLE_SEP);

  const shiftRemaining = new Map<string, number>();
  let usedLeft = fleet.usedWorkloadSlots;
  const rank = { owned: 0, rental: 1, borrowed: 2 } as const;
  const activeCrew = vehicles
    .filter((v) => !v.lent && !v.id.startsWith('delivery-'))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || a.id.localeCompare(b.id));
  for (const v of activeCrew) {
    const usedHere = Math.min(PARK_ECONOMY.slotsPerForklift, usedLeft);
    usedLeft -= usedHere;
    shiftRemaining.set(v.id, PARK_ECONOMY.slotsPerForklift - usedHere);
  }

  return (
    <>
      {!rented && clear(BAY_TEMP_1) && (
        <Sprite
          name="forklift-rental"
          x={BAY_TEMP_1.x - FORKLIFT_W / 2}
          y={BAY_TEMP_1.y - FORKLIFT_H + 14}
          w={FORKLIFT_W}
          h={FORKLIFT_H}
          zIndex={BAY_TEMP_1.y}
          label="公共外租展示车"
        />
      )}
      {[BAY_LENT_1, BAY_LENT_0]
        .slice(0, neighborIdle)
        .filter(clear)
        .map((p) => (
          <Sprite
            key={p.x}
            name="forklift-neighbor"
            x={p.x - 36}
            y={p.y - 50}
            w={FORKLIFT_W}
            h={FORKLIFT_H}
            zIndex={356}
            label="B 仓闲车"
          />
        ))}
      {vehicles.map((v) => {
        const rem = shiftRemaining.get(v.id);
        const exhausted = rem === 0 && v.status === 'IDLE';
        const showShiftBadge =
          rem !== undefined &&
          v.status === 'IDLE' &&
          (exhausted || phase === 'dispatch' || fleet.usedWorkloadSlots > 0);
        return (
          <div
            key={v.id}
            className={
              'active-forklift ' + v.status.toLowerCase() + (exhausted ? ' shift-exhausted' : '')
            }
            style={
              {
                left: v.pos.x - FORKLIFT_W / 2,
                top: v.pos.y - FORKLIFT_H + 14,
                width: FORKLIFT_W,
                height: FORKLIFT_H,
                zIndex: Math.round(v.pos.y),
                '--lift': -4 * Math.sin(Math.PI * v.actionProgress) + 'px',
              } as CSSProperties
            }
          >
            <div
              className="forklift-forks"
              style={{ transform: v.facingLeft ? 'scaleX(-1)' : undefined }}
            >
              <img
                className="active-forklift-body"
                src={art(v.sprite)}
                alt={v.lent ? '借出叉车' : exhausted ? '叉车（今日满班）' : '叉车'}
                draggable={false}
              />
              {(v.status === 'LOADING' || v.status === 'UNLOADING') && (
                <img className="forklift-tines" src={art(v.sprite)} alt="" draggable={false} />
              )}
              {v.carry && (
                <img
                  className="active-forklift-cargo"
                  src={art('sku-' + v.carry.skuId)}
                  alt={SKUS[v.carry.skuId].name}
                  draggable={false}
                />
              )}
            </div>
            {v.carry && <span className="active-forklift-qty">×{v.carry.quantity}</span>}
            {v.status === 'WAITING_TRAFFIC' && <span className="forklift-wait-badge">让行</span>}
            {showShiftBadge && (
              <span className={'forklift-shift-badge ' + (exhausted ? 'exhausted' : '')}>
                {exhausted ? '今日满班' : `余${rem}格`}
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}
export interface SlotFx {
  kind: 'added' | 'removed';
  fxSeq: number;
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
  heatActive: boolean;
  moveSource: SlotId | null;
  pickingOrderDemand?: ReadonlyMap<SkuId, number>;
  pickedSlots: readonly Pick[];
  recommendedSlotIds: ReadonlySet<SlotId>;
  routePoints: readonly Point[];
  routeValid: boolean;
  projectedSlots: Record<SlotId, ReturnType<typeof getProjectedSlot>>;
  projectedStaging: readonly InventoryBatch[];
  slotFx: Partial<Record<SlotId, SlotFx>>;
  popups: readonly WorldPopup[];
  onHoldBatch: (id: string) => void;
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
  heatActive,
  moveSource,
  pickingOrderDemand,
  pickedSlots,
  recommendedSlotIds,
  routePoints,
  routeValid,
  projectedSlots,
  projectedStaging,
  slotFx,
  popups,
  onHoldBatch,
}: ParkEntitiesProps) {
  const wh = state.warehouses.player!;
  const { park } = state;
  const eiq = useMemo(() => (heatActive ? analyzeEiqSlotting(state) : null), [state, heatActive]);
  const segments = useMemo(() => buildDistinctSegments(routePoints), [routePoints]);
  const activePutawaySlot = heldBatch ? (hoveredSlot ?? nearSlotId) : null;
  return (
    <>
      {/* 透明剖面 4°C 冷藏库 */}
      <ColdRoomCutaway />
      {park.upgrades.player.includes('dock_canopy') && (
        <span className="world-facility canopy">越库雨棚</span>
      )}
      {park.upgrades.player.includes('air_curtain') && (
        <span className="world-facility curtain">恒湿风帘</span>
      )}

      {/* 地面 Return Routing 虚线路径（去重线段，避免往返叠成实线） */}
      {routePoints.length > 1 && (
        <svg
          className={'world-route-svg ' + (routeValid ? 'valid' : 'invalid')}
          viewBox="0 0 1420 768"
          aria-hidden="true"
        >
          {segments.map((seg, i) => (
            <line
              key={'out-' + i}
              className="route-outline"
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
            />
          ))}
          {segments.map((seg, i) => (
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
        const { displayBatch, inboundPending } = projectedSlots[layout.id];
        const batch = heatActive ? wh.slots[layout.id].batch : displayBatch;
        const grade = batch && eiq?.rows.find((r) => r.skuId === batch.skuId)?.grade;
        const pick = pickingActive ? pickedSlots.find((p) => p.slotId === layout.id) : undefined;
        const isRecommended = pickingActive && recommendedSlotIds.has(layout.id);
        const isDemandMatch =
          pickingActive &&
          !!batch &&
          (!pickingOrderDemand || (pickingOrderDemand.get(batch.skuId) ?? 0) > 0);
        const isTargetPutaway = activePutawaySlot === layout.id;
        const putawayOk = isTargetPutaway && putawayPreview?.ok;
        const conflictingSlots = putawayPreview?.ok ? putawayPreview.conflictingSlotIds : undefined;
        const conflictTarget = isTargetPutaway && !!conflictingSlots;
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
          conflictTarget || conflictingSlots?.includes(layout.id) ? 'slot-conflict' : '',
          pick ? 'slot-picked' : '',
          isDemandMatch ? 'slot-match' : '',
          isRecommended ? 'slot-fifo' : '',
          isExpiring ? 'slot-expiring' : '',
          hasSecondTier(state, 'player', layout.id) ? 'second-tier' : '',
          eiq?.misplacedSlots.some((m) => m.slotId === layout.id) ? 'eiq-misplaced' : '',
          heatActive && moveSource === layout.id ? 'move-source' : '',
          fx ? `slot-fx-${fx.kind}` : '',
        ]
          .filter(Boolean)
          .join(' ');

        const boxSize = layout.rackType === 'chilled' ? 44 : layout.id.startsWith('A-1') ? 32 : 40;

        const slotTitle = batch
          ? `${layout.id} · ${SKUS[batch.skuId].name} ×${batch.quantity} · ${
              batch.remainingDays === null
                ? '长期耐储'
                : isExpiring
                  ? '⚠ 保质期仅剩 1 天，今晚过夜将报废，建议优先出库或匀给 B 仓'
                  : `剩余保质期 ${batch.remainingDays} 天`
            }`
          : `${layout.id} · ${inboundPending ? '叉车正在运入中' : '空货位'}`;

        return (
          <button
            key={layout.id}
            type="button"
            className={classes}
            style={{ left: meta.x, top: meta.y, width: meta.w, height: meta.h }}
            title={slotTitle}
            aria-label={
              batch
                ? `${layout.id} ${SKUS[batch.skuId].name} × ${batch.quantity}`
                : `${layout.id} ${inboundPending ? '运入中' : '空货位'}`
            }
            onMouseEnter={() => onHoverSlot(layout.id)}
            onMouseLeave={() => onHoverSlot(null)}
            onClick={(e) => {
              e.stopPropagation();
              onSlotClick(layout.id);
            }}
          >
            {eiq && <span className={'eiq-badge grade-' + (grade || 'empty')}>{grade || '·'}</span>}
            {fx?.kind === 'removed' && (
              <i key={'rm-' + fx.fxSeq} className="slot-removal-flash" aria-hidden="true" />
            )}
            {inboundPending && !batch && <span className="slot-inbound-reserved">运入中</span>}
            {batch && (
              <div
                key={'crate-' + (fx?.kind === 'added' ? fx.fxSeq : 0)}
                className="slot-crate-wrap"
              >
                <img
                  className={'slot-crate ' + (isExpiring ? 'expiry' : '')}
                  src={art('sku-' + batch.skuId)}
                  alt=""
                  draggable={false}
                  style={{ width: boxSize, height: boxSize }}
                />
                {batch.quantity > SKUS[batch.skuId].slotCapacity && (
                  <img
                    className="tier-crate"
                    src={art('sku-' + batch.skuId)}
                    alt="二层叠箱"
                    draggable={false}
                    style={{ width: boxSize, height: boxSize }}
                  />
                )}
                {isExpiring && <span className="slot-expiry-tag">临期1天</span>}
                <span className={'slot-qty-badge ' + (isExpiring ? 'urgent' : '')}>
                  ×{batch.quantity}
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
              <span
                className={
                  'slot-tip-bubble ' +
                  (conflictTarget ? 'conflict' : putawayPreview.ok ? 'ok' : 'bad')
                }
              >
                {putawayPreview.ok
                  ? `${layout.id} · 往返 ${putawayPreview.steps} 步 · ${money(putawayPreview.fee)} [点击 / E]`
                  : `${layout.id} · ${putawayPreview.error.message}`}
                {conflictTarget && (
                  <small>
                    {warningText.WARN_INCOMPATIBLE_ADJACENT}（{conflictingSlots.join('、')}）
                  </small>
                )}
              </span>
            )}
          </button>
        );
      })}

      {/* 月台暂存托盘堆垛（按脚底 y 排序） */}
      {projectedStaging.slice(0, 6).map((b, i) => {
        const risk = manifestWarning(state.park.lotQuality[b.batchId]);
        const y = 384 + Math.floor(i / 3) * 22;
        const isExpiring = b.remainingDays === 1;
        return (
          <button
            type="button"
            disabled={!wh.staging.some((logical) => logical.batchId === b.batchId)}
            onClick={(e) => {
              e.stopPropagation();
              onHoldBatch(b.batchId);
            }}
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
            {risk && <span className="manifest-risk">{risk}</span>}
            <span className={'slot-qty-badge ' + (isExpiring ? 'urgent' : '')}>×{b.quantity}</span>
          </button>
        );
      })}
      {projectedStaging.length > 6 && (
        <b className="world-count" style={{ left: 568, top: 416, zIndex: 430 }}>
          +{projectedStaging.length - 6}
        </b>
      )}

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
