import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  getNeighborObservation,
  LAYOUT,
  SKUS,
  type InventoryBatch,
  type Pick,
  type Point,
  type SkuId,
  type SlotId,
  NEIGHBOR_PERSONALITIES,
} from '@storage/game-core';
import {
  art,
  requestText,
  type ActiveOverlay,
  type WorldPopup,
  type ParkGame,
  type PutawayResult,
} from '../parkUi';
import {
  stepFleetSimulation,
  consumeVisualEvents,
  getProjectedSlot,
  getProjectedStaging,
  getFleetPlayerObstacles,
  fleetRenderSnapshot,
  type FleetSimulation,
} from './fleetTraffic';
import { ParkEntities, NightLights, FleetSprites, type SlotFx } from './ParkEntities';
import {
  WORLD_HEIGHT,
  WORLD_WIDTH,
  SPAWN,
  STATIONS,
  stationIds,
  nearbyStation,
  nearbySlot,
  findPath,
  findPathToNearest,
  getDynamicVehicleObstacles,
  moveAlongRoute,
  walkingStep,
  WALK_SPEED,
  moveWithSliding,
  distance,
  SLOT_WORLD_MAP,
  type Station,
} from './parkWorld';

const vectors: Record<string, Point> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

const keys: Record<string, string> = {
  w: 'ArrowUp',
  s: 'ArrowDown',
  a: 'ArrowLeft',
  d: 'ArrowRight',
};

const codeKeys: Record<string, string> = {
  KeyW: 'ArrowUp',
  ArrowUp: 'ArrowUp',
  KeyS: 'ArrowDown',
  ArrowDown: 'ArrowDown',
  KeyA: 'ArrowLeft',
  ArrowLeft: 'ArrowLeft',
  KeyD: 'ArrowRight',
  ArrowRight: 'ArrowRight',
};

function resolveDir(e: KeyboardEvent): string | undefined {
  const dir = codeKeys[e.code] || keys[e.key.toLowerCase()] || e.key;
  return vectors[dir] ? dir : undefined;
}

const buildings: Record<Station, [number, number, number, number]> = {
  desk: [32, 268, 248, 152],
  shelf: [426, 366, 178, 86],
  bulletin: [753, 26, 158, 164],
  rental: [749, 351, 148, 167],
  neighbor: [1044, 393, 130, 127],
};

// dispatcher-walk-aligned.png：Col 1 是双脚并拢自然站立帧，WALK_CYCLE 为流畅 6 帧步态
const IDLE_FRAME = 1;
const WALK_CYCLE = [1, 2, 3, 4, 5, 0] as const;

interface DustPuff {
  id: number;
  x: number;
  y: number;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export interface ParkSceneProps {
  state: ParkGame;
  night: boolean;
  overlay: ActiveOverlay;
  open: (s: Station) => void;
  deskVisit: number;
  heldBatch: InventoryBatch | null;
  heldQuantity: number;
  hoveredSlot: SlotId | null;
  onHoverSlot: (slotId: SlotId | null) => void;
  putawayPreview: PutawayResult | null;
  onNearSlotChange: (slotId: SlotId | null) => void;
  onPutawaySlot: (slotId: SlotId) => void;
  onMoveSlot?: (slotId: SlotId) => void;
  moveSource: SlotId | null;
  pickingActive: boolean;
  pickingOrderDemand?: ReadonlyMap<SkuId, number>;
  pickedSlots: readonly Pick[];
  recommendedSlotIds: ReadonlySet<SlotId>;
  onPickSlot: (slotId: SlotId) => void;
  routePoints: readonly Point[];
  routeValid: boolean;
  sim: FleetSimulation;
  onHoldBatch: (id: string) => void;
  onDismissDispatch: () => void;
}

export function ParkScene({
  state,
  night,
  overlay,
  open,
  deskVisit,
  heldBatch,
  heldQuantity,
  hoveredSlot,
  onHoverSlot,
  putawayPreview,
  onNearSlotChange,
  onPutawaySlot,
  onMoveSlot,
  moveSource,
  pickingActive,
  pickingOrderDemand,
  pickedSlots,
  recommendedSlotIds,
  onPickSlot,
  routePoints,
  routeValid,
  sim,
  onHoldBatch,
  onDismissDispatch,
}: ParkSceneProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const actor = useRef<HTMLDivElement>(null);
  const sprite = useRef<HTMLDivElement>(null);

  const position = useRef<Point>({ ...SPAWN });
  const camera = useRef<Point>({ ...SPAWN });
  const route = useRef<Point[]>([]);
  const destination = useRef<Station | null>(null);
  const lookAtTarget = useRef<Point | null>(null);
  const held = useRef(new Set<string>());
  const view = useRef({ width: 1280, height: 720, coverScale: 1, zoom: 1.04 });
  const facing = useRef(0);
  const currentFrameRef = useRef<number>(IDLE_FRAME);
  const isMovingRef = useRef(false);
  const dustSeq = useRef(0);
  const lastStepIdx = useRef(-1);

  const [near, setNear] = useState<Station | undefined>(nearbyStation(SPAWN));
  const [nearSlotId, setNearSlotId] = useState<SlotId | null>(() => nearbySlot(SPAWN));
  const [atFence, setAtFence] = useState(false);
  const [isIdle, setIsIdle] = useState(true);
  const [facingState, setFacingState] = useState(0);
  const [dusts, setDusts] = useState<DustPuff[]>([]);

  const obs = useMemo(() => getNeighborObservation(state), [state]);
  const [fleetVehicles, setVehicles] = useState(() => fleetRenderSnapshot(sim));
  const fleetObstacles = useRef<ReturnType<typeof getFleetPlayerObstacles>>([]);
  const obstacles = getDynamicVehicleObstacles(state, fleetObstacles.current);
  const wh = state.warehouses.player!;
  const projectedSlots = useMemo(
    () =>
      Object.fromEntries(
        LAYOUT.map(({ id }) => [id, getProjectedSlot(id, wh.slots[id], sim)]),
      ) as Record<SlotId, ReturnType<typeof getProjectedSlot>>,
    [wh.slots, sim, sim.inventoryVersion],
  );
  const nearbyBatch = nearSlotId && projectedSlots[nearSlotId].displayBatch;
  const projectedStaging = useMemo(
    () => getProjectedStaging(wh.staging, sim),
    [wh.staging, sim, sim.inventoryVersion],
  );
  const [slotFx, setSlotFx] = useState<Partial<Record<SlotId, SlotFx>>>({});
  const [popups, setPopups] = useState<WorldPopup[]>([]);
  const fxSeq = useRef(0);
  const expirations = useRef<{ until: number; slot?: SlotId; seq?: number; popup?: string }[]>([]);
  useLayoutEffect(() => {
    setVehicles(fleetRenderSnapshot(sim));
    fleetObstacles.current = getFleetPlayerObstacles(sim);
  }, [state, sim]);
  useLayoutEffect(() => {
    if (state.park.phase === 'evening' || state.park.phase === 'morning') {
      setSlotFx({});
      setPopups([]);
      expirations.current = [];
    }
  }, [state.day, state.park.phase]);

  // 持有回调最新引用以保持动画循环稳定，不随渲染重启
  const latestRef = useRef({
    obstacles,
    heldBatch,
    nearSlotId,
    overlay,
    open,
    onPutawaySlot,
    onPickSlot,
    onNearSlotChange,
    onDismissDispatch,
    onMoveSlot,
    slots: wh.slots,
  });
  latestRef.current = {
    obstacles,
    heldBatch,
    nearSlotId,
    overlay,
    open,
    onPutawaySlot,
    onPickSlot,
    onNearSlotChange,
    onDismissDispatch,
    onMoveSlot,
    slots: wh.slots,
  };

  // 全屏覆盖（Cover）与平滑摄像机变换
  function applyCameraAndActor(frameCol: number, idle: boolean) {
    if (!world.current || !actor.current || !sprite.current) return;
    currentFrameRef.current = frameCol;
    const p = position.current;
    const cam = camera.current;
    const { width, height, coverScale, zoom } = view.current;
    const scale = coverScale * zoom;

    const minLeft = Math.min(0, width - WORLD_WIDTH * scale);
    const minTop = Math.min(0, height - WORLD_HEIGHT * scale);
    const rawLeft = width / 2 - cam.x * scale;
    const rawTop = height / 2 - cam.y * scale;
    const tx = Math.min(0, Math.max(minLeft, rawLeft));
    const ty = Math.min(0, Math.max(minTop, rawTop));

    world.current.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    actor.current.style.transform = `translate3d(${p.x - 50}px, ${p.y - 104}px, 0)`;
    actor.current.style.zIndex = String(Math.round(p.y));
    sprite.current.style.backgroundPosition = `${-100 * frameCol}px ${-112 * facing.current}px`;

    if (isMovingRef.current === idle) {
      isMovingRef.current = !idle;
      setIsIdle(idle);
    }
  }

  function getCameraGoal(): Point {
    const mode = latestRef.current.overlay;
    if (mode === 'neighbor') return { x: 1055, y: 315 };
    if (mode === 'dispatch') return { x: 460, y: 245 };
    const p = position.current;
    return { x: p.x, y: p.y - 34 };
  }

  useLayoutEffect(() => {
    const resize = () => {
      if (!viewport.current) return;
      const { width, height } = viewport.current.getBoundingClientRect();
      if (!width || !height) return;
      const coverScale = Math.max(width / WORLD_WIDTH, height / WORLD_HEIGHT);
      view.current = { ...view.current, width, height, coverScale };
      applyCameraAndActor(currentFrameRef.current, !isMovingRef.current);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (deskVisit) {
      position.current = { ...STATIONS.desk };
      camera.current = { ...STATIONS.desk };
      facing.current = 0;
      setFacingState(0);
      setNear('desk');
      const ns = nearbySlot(STATIONS.desk);
      setNearSlotId(ns);
      latestRef.current.onNearSlotChange(ns);
      setAtFence(false);
      applyCameraAndActor(IDLE_FRAME, true);
    }
  }, [deskVisit]);

  const modalLocked = overlay !== null && overlay !== 'dispatch';

  useEffect(() => {
    const stop = () => {
      held.current.clear();
      route.current = [];
      destination.current = null;
      lookAtTarget.current = null;
    };

    if (modalLocked) {
      stop();
      applyCameraAndActor(IDLE_FRAME, true);
    }

    function updateFacing(dx: number, dy: number) {
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      if (ax < 0.05 && ay < 0.05) return;
      let next = facing.current;
      if (next === 1 || next === 2) {
        if (ay > ax * 1.25) next = dy < 0 ? 3 : 0;
        else if (ax > 0.2) next = dx < 0 ? 1 : 2;
      } else {
        if (ax > ay * 1.25) next = dx < 0 ? 1 : 2;
        else if (ay > 0.2) next = dy < 0 ? 3 : 0;
      }
      if (next !== facing.current) {
        facing.current = next;
        setFacingState(next);
      }
    }

    function spawnDust(p: Point) {
      const id = ++dustSeq.current;
      setDusts((prev) => [...prev.slice(-11), { id, x: p.x, y: p.y }]);
      window.setTimeout(() => {
        setDusts((prev) => prev.filter((d) => d.id !== id));
      }, 380);
    }

    function keydown(e: KeyboardEvent) {
      if (modalLocked || e.altKey || e.ctrlKey || e.metaKey || isTypingTarget(e.target)) return;
      const dir = resolveDir(e);
      if (dir) {
        e.preventDefault();
        if (latestRef.current.overlay === 'dispatch') {
          latestRef.current.onDismissDispatch();
        }
        held.current.add(dir);
        route.current = [];
        destination.current = null;
        lookAtTarget.current = null;
      }
      if ((e.code === 'KeyE' || e.key.toLowerCase() === 'e') && !e.repeat) {
        const curOverlay = latestRef.current.overlay;
        const curHeld = latestRef.current.heldBatch;
        const curSlot = latestRef.current.nearSlotId;
        if (curOverlay === 'dispatch') {
          if (curSlot && latestRef.current.slots[curSlot].batch) {
            e.preventDefault();
            latestRef.current.onPickSlot(curSlot);
          }
          return;
        }
        if (curOverlay !== null) return;
        if (curSlot && latestRef.current.onMoveSlot) {
          e.preventDefault();
          latestRef.current.onMoveSlot(curSlot);
          return;
        }
        if (curHeld && curSlot) {
          e.preventDefault();
          latestRef.current.onPutawaySlot(curSlot);
          return;
        }
        if (!curHeld && curSlot && latestRef.current.slots[curSlot].batch) {
          e.preventDefault();
          latestRef.current.onPickSlot(curSlot);
          return;
        }
        const station = nearbyStation(position.current);
        if (station) {
          e.preventDefault();
          latestRef.current.open(station);
        }
      }
    }

    function keyup(e: KeyboardEvent) {
      const dir = resolveDir(e);
      if (dir) held.current.delete(dir);
    }

    let last = 0;
    let anim = 0;
    let raf = 0;
    let wasMoving = false;

    function tick(time: number) {
      const dt = last ? (time - last) / 1000 : 0;
      last = time;

      const p = position.current;
      if (sim.orders.length || sim.vehicles.some((v) => v.status !== 'IDLE') || sim.visitor) {
        stepFleetSimulation(sim, Math.min(dt, 0.04), p);
        fleetObstacles.current = getFleetPlayerObstacles(sim);
        latestRef.current.obstacles = fleetObstacles.current;
        setVehicles(fleetRenderSnapshot(sim));
      }
      if (sim.events.slotFx.length || sim.events.popups.length) {
        const events = consumeVisualEvents(sim);
        for (const fx of events.slotFx) {
          const seq = ++fxSeq.current,
            until = time + 650;
          setSlotFx((prev) => ({ ...prev, [fx.slotId]: { kind: fx.kind, fxSeq: seq } }));
          expirations.current.push({ until, slot: fx.slotId, seq });
        }
        if (events.popups.length) {
          setPopups((prev) => [...prev, ...events.popups]);
          for (const popup of events.popups)
            expirations.current.push({ until: time + 1650, popup: popup.id });
        }
      }
      expirations.current = expirations.current.filter((e) => {
        if (e.until > time) return true;
        if (e.slot) {
          const slot = e.slot;
          setSlotFx((prev) => {
            if (prev[slot]?.fxSeq !== e.seq) return prev;
            const next = { ...prev };
            delete next[slot];
            return next;
          });
        }
        if (e.popup) setPopups((prev) => prev.filter((p) => p.id !== e.popup));
        return false;
      });
      let next = p;
      let moveDx = 0;
      let moveDy = 0;

      if (!modalLocked) {
        const target = route.current[0];
        let dx = 0;
        let dy = 0;
        for (const key of held.current) {
          dx += vectors[key]!.x;
          dy += vectors[key]!.y;
        }
        const obstacles = latestRef.current.obstacles;
        if (target) {
          let remaining = dt;
          while (route.current.length) {
            const waypoint = route.current[0]!;
            const step = walkingStep(waypoint.x - next.x, waypoint.y - next.y, remaining, true);
            const previous = next;
            next = moveAlongRoute(previous, step.x, step.y, obstacles);
            if (distance(next, waypoint) >= 0.000001) {
              if ((step.x || step.y) && distance(previous, next) === 0) stop();
              break;
            }
            const travel = Math.hypot(step.x, step.y);
            remaining = Math.max(0, remaining - travel / WALK_SPEED);
            route.current.shift();
          }
        } else {
          const step = walkingStep(dx, dy, dt, false);
          if (step.x || step.y) next = moveWithSliding(p, step.x, step.y, obstacles);
        }
        moveDx = next.x - p.x;
        moveDy = next.y - p.y;
      }

      const moved = distance(p, next);
      let currentFrame = IDLE_FRAME;

      if (moved > 0) {
        position.current = next;
        anim += moved;
        const stepIdx = Math.floor(anim / 18) % WALK_CYCLE.length;
        currentFrame = WALK_CYCLE[stepIdx]!;
        updateFacing(moveDx, moveDy);

        if (stepIdx !== lastStepIdx.current && (currentFrame === 2 || currentFrame === 5)) {
          spawnDust(next);
        }
        lastStepIdx.current = stepIdx;

        setNear(nearbyStation(next));
        const ns = nearbySlot(next);
        if (ns !== latestRef.current.nearSlotId) {
          setNearSlotId(ns);
          latestRef.current.onNearSlotChange(ns);
        }
        setAtFence(next.x > 840);
      } else {
        if (wasMoving) {
          if (lookAtTarget.current) {
            updateFacing(lookAtTarget.current.x - next.x, lookAtTarget.current.y - next.y);
            lookAtTarget.current = null;
          }
          lastStepIdx.current = -1;
        }
        currentFrame = IDLE_FRAME;
      }

      wasMoving = moved > 0;

      if (!route.current.length && destination.current) {
        const station = destination.current;
        destination.current = null;
        latestRef.current.open(station);
      }

      // 摄像机指数缓动跟随
      const camGoal = getCameraGoal();
      const lerp = dt > 0 ? 1 - Math.exp(-9 * dt) : 1;
      camera.current = {
        x: camera.current.x + (camGoal.x - camera.current.x) * lerp,
        y: camera.current.y + (camGoal.y - camera.current.y) * lerp,
      };

      applyCameraAndActor(currentFrame, !wasMoving);
      raf = requestAnimationFrame(tick);
    }

    raf = requestAnimationFrame(tick);
    window.addEventListener('keydown', keydown);
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', stop);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', stop);
      stop();
    };
  }, [modalLocked, sim]);

  const walkTo = useCallback(
    (target: Point, station: Station | null = null) => {
      if (modalLocked) return;
      if (latestRef.current.overlay === 'dispatch') {
        latestRef.current.onDismissDispatch();
      }
      const obstacles = fleetObstacles.current;
      held.current.clear();
      if (station) {
        const exact = findPath(position.current, target, obstacles);
        if (exact.length > 0) {
          route.current = exact;
          destination.current = station;
          lookAtTarget.current = target;
          return;
        }
      }
      const res = findPathToNearest(position.current, target, obstacles);
      route.current = res.path;
      destination.current = res.path.length ? station : null;
      lookAtTarget.current = res.snapped ? target : null;
    },
    [modalLocked],
  );

  const handleSlotClick = useCallback(
    (slotId: SlotId) => {
      if (onMoveSlot) return onMoveSlot(slotId);
      if (heldBatch) {
        onPutawaySlot(slotId);
        return;
      }
      if (pickingActive) {
        onPickSlot(slotId);
        return;
      }
      const meta = SLOT_WORLD_MAP[slotId];
      walkTo(meta.standPoint);
      lookAtTarget.current = { x: meta.cx, y: meta.cy };
    },
    [heldBatch, onPutawaySlot, onMoveSlot, pickingActive, onPickSlot, walkTo],
  );

  return (
    <section
      className="scene"
      ref={viewport}
      aria-label="禾仓物流园区"
      onWheel={(e) => {
        const delta = e.deltaY < 0 ? 0.08 : -0.08;
        const nextZoom = Math.min(1.75, Math.max(1.0, view.current.zoom + delta));
        if (nextZoom !== view.current.zoom) {
          view.current.zoom = nextZoom;
          applyCameraAndActor(currentFrameRef.current, !isMovingRef.current);
        }
      }}
    >
      <div
        className="world"
        ref={world}
        style={{
          width: WORLD_WIDTH,
          height: WORLD_HEIGHT,
          backgroundImage: 'url(' + art('park-world-safe') + ')',
        }}
        onClick={(e) => {
          if (modalLocked) return;
          if (
            document.activeElement instanceof HTMLElement &&
            isTypingTarget(document.activeElement)
          ) {
            document.activeElement.blur();
          }
          const box = e.currentTarget.getBoundingClientRect();
          const scale = view.current.coverScale * view.current.zoom;
          walkTo({
            x: (e.clientX - box.left) / scale,
            y: (e.clientY - box.top) / scale,
          });
        }}
      >
        <ParkEntities
          state={state}
          obs={obs}
          heldBatch={heldBatch}
          heldQuantity={heldQuantity}
          nearSlotId={nearSlotId}
          putawayPreview={putawayPreview}
          hoveredSlot={hoveredSlot}
          onHoverSlot={onHoverSlot}
          onSlotClick={handleSlotClick}
          pickingActive={pickingActive}
          heatActive={!!onMoveSlot}
          moveSource={moveSource}
          pickingOrderDemand={pickingOrderDemand}
          pickedSlots={pickedSlots}
          recommendedSlotIds={recommendedSlotIds}
          routePoints={routePoints}
          routeValid={routeValid}
          projectedSlots={projectedSlots}
          projectedStaging={projectedStaging}
          slotFx={slotFx}
          popups={popups}
          onHoldBatch={onHoldBatch}
        />

        <FleetSprites
          vehicles={fleetVehicles}
          fleet={state.park.fleets.player}
          phase={state.park.phase}
          neighborIdle={obs.idleForklifts}
        />
        {/* 步态轻尘粒子 */}
        {dusts.map((d) => (
          <span
            key={d.id}
            className="walk-dust"
            style={{ left: d.x, top: d.y, zIndex: Math.round(d.y) - 1 }}
            aria-hidden="true"
          />
        ))}

        {/* 调度员角色 + 投影 + 双手抱箱 */}
        <div className="dispatcher-anchor" ref={actor} aria-label="调度员">
          <div className="dispatcher-shadow" aria-hidden="true" />
          <div
            ref={sprite}
            className={'dispatcher-sprite ' + (isIdle ? 'idle' : 'moving')}
            style={{ backgroundImage: 'url(' + art('dispatcher-walk-aligned') + ')' }}
          >
            {heldBatch && (
              <img
                className={'dispatcher-carry dir-' + facingState}
                src={art('sku-' + heldBatch.skuId)}
                alt=""
                draggable={false}
              />
            )}
          </div>
        </div>

        {night && <NightLights />}

        {/* 园区站点热区与紧凑暖木浮标 */}
        {stationIds.map((id) => {
          const s = STATIONS[id];
          const [left, top, width, height] = buildings[id];
          const walk = (e: React.MouseEvent) => {
            e.stopPropagation();
            if (modalLocked) return;
            if (overlay === 'dispatch') {
              onDismissDispatch();
            }
            if (distance(position.current, s) <= 44) {
              open(id);
            } else {
              walkTo(s, id);
            }
          };
          const showMarker =
            overlay === null ||
            (overlay === 'dispatch' && id !== 'shelf') ||
            (overlay === 'neighbor' && id === 'neighbor');
          const markerPos = id === 'desk' ? { x: 222, y: 318 } : s;
          return (
            <div key={id}>
              <div
                className="building"
                aria-hidden="true"
                style={{ left, top, width, height }}
                onClick={walk}
              />
              {showMarker && (
                <button
                  type="button"
                  className={'station-marker ' + (near === id ? 'near' : '')}
                  style={{ left: markerPos.x, top: markerPos.y }}
                  onClick={walk}
                >
                  {s.name}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {state.park.weather === 'rainy' && <div className="scene-rain" aria-hidden="true" />}

      {/* 场景悬浮交互提示（不遮挡底部热键栏与抱箱微控条） */}
      {overlay === null && (
        <div className={'scene-notes ' + (heldBatch ? 'with-carry' : '')}>
          {atFence && (
            <span className="fence-note">
              隔围栏目测 · {NEIGHBOR_PERSONALITIES[state.park.neighbor.personality].name}有{' '}
              {obs.idleForklifts} 台闲车 · 货架{' '}
              {Object.values(obs.rackFill).reduce((n, r) => n + r.occupied, 0)}/24 格 ·{' '}
              {requestText(obs.activeRequest)}
            </span>
          )}
          {onMoveSlot && nearSlotId ? (
            <button type="button" onClick={() => onMoveSlot(nearSlotId)}>
              <kbd>E</kbd> {moveSource ? '移入' : '选源格'} {nearSlotId}
            </button>
          ) : heldBatch && nearSlotId ? (
            <button type="button" onClick={() => onPutawaySlot(nearSlotId)}>
              <kbd>E</kbd> 放入 {nearSlotId}
            </button>
          ) : nearSlotId && nearbyBatch ? (
            <button type="button" onClick={() => onPickSlot(nearSlotId)}>
              <kbd>E</kbd> 拣选 {nearSlotId} · {SKUS[nearbyBatch.skuId].name}
              {!!nearbyBatch.humidityLossPercent &&
                ` · 受潮折损 ${nearbyBatch.humidityLossPercent}%`}
            </button>
          ) : (
            near && (
              <button type="button" onClick={() => open(near)}>
                <kbd>E</kbd> {STATIONS[near].name} · 交互
              </button>
            )
          )}
        </div>
      )}

      {/* 触控/窄屏方向键 */}
      <div className="dpad" aria-label="触控方向键">
        {Object.keys(vectors).map((dir, i) => (
          <button
            key={dir}
            type="button"
            aria-label={['向上', '向下', '向左', '向右'][i]}
            className={dir}
            onPointerDown={(e) => {
              e.preventDefault();
              if (modalLocked) return;
              if (overlay === 'dispatch') onDismissDispatch();
              e.currentTarget.setPointerCapture(e.pointerId);
              route.current = [];
              destination.current = null;
              held.current.add(dir);
            }}
            onLostPointerCapture={() => held.current.delete(dir)}
          >
            {['▲', '▼', '◀', '▶'][i]}
          </button>
        ))}
      </div>
    </section>
  );
}
