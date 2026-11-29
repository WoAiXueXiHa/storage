import {
  DOCK,
  FRONT_CROSS_AISLE_Y,
  REAR_CROSS_AISLE_Y,
  LAYOUT,
  SKUS,
  ECONOMY,
  calculateSingleWaySteps,
  type InventoryBatch,
  type Pick,
  type Point,
  type SlotId,
  type WarehouseState,
} from '@storage/game-core';
import { Art, Icon, Life, Quantity, money } from './ui';
import type { ReactNode } from 'react';

const aisles = [...new Set(LAYOUT.map((s) => s.accessX))];
const columns = Array.from({ length: 12 }, (_, x) => (aisles.includes(x) ? 35 : 100));
const rows = [30, 87, 87, 87, 36, 38]; // 从后横道到月台的屏幕行高
const sum = (sizes: number[]) => sizes.reduce((total, n) => total + n, 0);
const center = (sizes: number[], index: number) => sum(sizes.slice(0, index)) + sizes[index]! / 2;
const screenRow = (y: number) => REAR_CROSS_AISLE_Y - y;
const gridPosition = (x: number, y: number) => ({ gridColumn: x + 1, gridRow: screenRow(y) + 1 });
const tracks = (sizes: number[]) => sizes.map((n) => `minmax(0, ${n}fr)`).join(' ');

interface FloorProps {
  warehouse: WarehouseState;
  picks: Pick[];
  path: readonly Point[];
  target: SlotId | null;
  hover: (slot: SlotId | null) => void;
  choose: (slot: SlotId) => void;
  preview: ReactNode;
  mode: string;
  batch?: InventoryBatch;
  selectBatch: (batch: InventoryBatch) => void;
  qty: number;
  changeQty: (q: number) => void;
  cancel: () => void;
}
export function Warehouse({
  warehouse,
  picks,
  path,
  target,
  hover,
  choose,
  preview,
  mode,
  batch,
  selectBatch,
  qty,
  changeQty,
  cancel,
}: FloorProps) {
  return (
    <div className="floor-stack">
      <section className="panel plan-panel">
        <div className="panel-title">
          <Icon name="map" />
          <h2>仓库平面图</h2>
          <span className="mode">{mode}</span>
        </div>
        <div className="map-scroll" tabIndex={0} aria-label="仓库平面图，可横向滚动">
          <div className="map-inner">
            <div className="zone-headings">
              <span className="ambient">
                <b>A</b> 常温货架
              </span>
              <span className="chilled">
                <b>B</b> 冷藏货架
              </span>
              <span className="heavy">
                <b>C</b> 重型托盘
              </span>
            </div>
            <div
              className="floor-grid"
              style={{ gridTemplateColumns: tracks(columns), gridTemplateRows: tracks(rows) }}
            >
              {aisles.map((x) => (
                <div key={x} className="aisle" style={{ gridColumn: x + 1, gridRow: '2 / 5' }} />
              ))}
              <div className="cross rear" style={{ gridRow: screenRow(REAR_CROSS_AISLE_Y) + 1 }}>
                后横通道
              </div>
              <div className="cross front" style={{ gridRow: screenRow(FRONT_CROSS_AISLE_Y) + 1 }}>
                前横干道
              </div>
              {LAYOUT.map((layout) => {
                const slot = warehouse.slots[layout.id],
                  stock = slot.batch;
                const picked = picks.find((p) => p.slotId === slot.id);
                return (
                  <button
                    key={slot.id}
                    style={gridPosition(slot.x, slot.y)}
                    className={[
                      'rack',
                      slot.rackType,
                      stock ? 'stocked' : 'vacant',
                      picked ? 'picked' : '',
                      batch && target === slot.id ? 'target' : '',
                    ].join(' ')}
                    onMouseEnter={() => hover(slot.id)}
                    onMouseLeave={() => hover(null)}
                    onFocus={() => hover(slot.id)}
                    onBlur={() => hover(null)}
                    onClick={() => choose(slot.id)}
                  >
                    <b className="slot-id">{slot.id}</b>
                    {stock ? (
                      <>
                        <strong>{SKUS[stock.skuId].name}</strong>
                        <span>
                          {stock.quantity}/{SKUS[stock.skuId].slotCapacity} · <Life batch={stock} />
                        </span>
                      </>
                    ) : (
                      <span className="empty-rack">空位</span>
                    )}
                    <small>
                      {picked
                        ? `已拣 ${Number.isNaN(picked.quantity) ? '—' : picked.quantity} · `
                        : ''}
                      {calculateSingleWaySteps(slot)}步
                    </small>
                  </button>
                );
              })}
              <div className="dock-tile" style={gridPosition(DOCK.x, DOCK.y)}>
                <Icon name="dock" />
              </div>
              <span
                className="dock-label"
                style={{
                  ...gridPosition(DOCK.x + 1, DOCK.y),
                  gridColumn: `${DOCK.x + 2} / span 3`,
                }}
              >
                收发月台{' '}
                <small>
                  Dock ({DOCK.x},{DOCK.y})
                </small>
              </span>
              {path.length > 0 && (
                <svg
                  aria-label="本次作业的往返路径"
                  className="route"
                  viewBox={`0 0 ${sum(columns)} ${sum(rows)}`}
                  preserveAspectRatio="none"
                >
                  <polyline
                    points={path
                      .map((p) => `${center(columns, p.x)},${center(rows, screenRow(p.y))}`)
                      .join(' ')}
                  />
                  {path.slice(1, -1).map((p, i) => (
                    <circle
                      key={i}
                      cx={center(columns, p.x)}
                      cy={center(rows, screenRow(p.y))}
                      r="3"
                    />
                  ))}
                </svg>
              )}
            </div>
          </div>
        </div>
        <div className="preview" aria-live="polite">
          <span className="preview-mark">↳</span>
          <div>{preview}</div>
        </div>
      </section>
      <section className="panel staging">
        <div className="panel-title">
          <Icon name="dock" />
          <h2>月台暂存区</h2>
          <span className="count-tag">{warehouse.staging.length} 批待上架</span>
        </div>
        <div className="staging-body">
          <div className="batch-list">
            {warehouse.staging.map((b) => (
              <button
                className={'batch-card ' + (b.batchId === batch?.batchId ? 'active' : '')}
                key={b.batchId}
                aria-pressed={b.batchId === batch?.batchId}
                onClick={() => selectBatch(b)}
              >
                <span className={'swatch ' + SKUS[b.skuId].storageClass}>
                  <Art kind={b.skuId} />
                </span>
                <span>
                  <strong>
                    {SKUS[b.skuId].name} <b>×{b.quantity}</b>
                  </strong>
                  <small>
                    <Life batch={b} /> · 第 {b.receivedDay} 天到货
                  </small>
                </span>
              </button>
            ))}
          </div>
          {!warehouse.staging.length && <p className="empty-note">月台已清空。</p>}
          {batch && (
            <div className="putaway-controls">
              <strong>{SKUS[batch.skuId].name}</strong>
              <label>
                上架数量 <Quantity label="上架数量" value={qty} change={changeQty} />
              </label>
              <button onClick={cancel}>取消上架</button>
            </div>
          )}
          {warehouse.staging.length > 0 && (
            <small className="dock-note">
              过夜滞留费 {money(ECONOMY.stagingFeePerBatch)} / 批，生鲜在月台过夜会加速损耗。
            </small>
          )}
        </div>
      </section>
    </div>
  );
}
