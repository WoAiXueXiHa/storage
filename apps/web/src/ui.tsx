import { useEffect, useId, useRef, type ReactNode } from 'react';
import { type SkuId, type InventoryBatch, type PutawayWarning } from '@storage/game-core';

export const money = (amount: number) => '¥' + amount.toLocaleString('zh-CN');
export const zones = { ambient: 'A 常温', chilled: 'B 冷藏', heavy: 'C 重型' };
export const trends = { up: '↑', flat: '→', down: '↓' };
export const warningText: Record<PutawayWarning, string> = {
  WARN_CHILLED_MISPLACED: '生鲜错放，过夜保质期将加速衰减',
  WARN_RACK_COST_SUBOPTIMAL: '占用高费率货架，日结将收取运维费',
};
export function Life({ batch }: { batch: InventoryBatch }) {
  return (
    <span className={batch.remainingDays !== null && batch.remainingDays <= 1 ? 'urgent' : ''}>
      {batch.remainingDays === null ? '长期' : `剩 ${batch.remainingDays} 天`}
    </span>
  );
}

const drawings: Record<SkuId | 'crate', ReactNode> = {
  crate: (
    <>
      <path fill="#bd925a" d="m3 10 13-7 13 7-13 8z" />
      <path fill="#cfa565" d="m3 10 13 8v12L3 22z" />
      <path fill="#986b42" d="m16 18 13-8v12l-13 8z" />
      <path d="m9 7 14 8v5m-16-4 5 3" />
    </>
  ),
  drink: (
    <>
      <path fill="#b3d4c3" d="M6 6h6v5l2 3v13H4V14l2-3z" />
      <path fill="#77ac99" d="M19 3h6v6l3 4v14H17V13l2-4z" />
      <path fill="#f2c47b" d="M4 17h10v6H4zm13-2h11v7H17z" />
      <path d="M6 5h6m7-3h6" />
    </>
  ),
  snack: (
    <>
      <path fill="#cf9560" d="m3 12 13-6 13 6-13 6z" />
      <path fill="#e5b786" d="m3 12 13 6v10L3 22z" />
      <path fill="#c18955" d="m16 18 13-6v10l-13 6z" />
      <path stroke="#9d5349" strokeWidth="3" d="m9 9 14 6v9m-13 0v-9l13-6" />
      <path fill="#bd6b54" d="M16 9C4 8 8 0 13 4l3 5q7-11 9-5 1 4-9 5z" />
    </>
  ),
  milk: (
    <>
      <path fill="#fbefcd" d="M9 4h13v4l4 5v15H6V13l3-5z" />
      <path fill="#81adba" d="M6 17h20v7H6zM9 4h13v4H9z" />
      <path d="m6 13 5-1 1-4m10 0-3 5v15" />
      <path d="M9 20h6" stroke="#fff3da" />
    </>
  ),
  cherry: (
    <>
      <path stroke="#567b49" d="M9 20Q13 9 18 4q2 9 5 16" />
      <path fill="#88a662" d="M18 4q8-4 11 4-8 2-11-4z" />
      <circle cx="9" cy="22" r="6" fill="#bc6553" />
      <circle cx="23" cy="22" r="6" fill="#a94e47" />
      <path stroke="#f9cf98" d="m6 21 2-2m12 2 2-2" />
    </>
  ),
  oil: (
    <>
      <path fill="#e4b762" d="M6 8h20v18H6z" />
      <path fill="#efcf85" d="m6 8 4-4h12l4 4z" />
      <path d="M6 13h20M6 22h20m-16 5v2m12-2v2" />
      <path fill="#8e7750" d="M3 26h26v3H3z" />
      <path d="M10 15v4m12-4v4" />
    </>
  ),
  appliance: (
    <>
      <path fill="#8fa9a4" d="M6 4h21v24H6z" />
      <path fill="#d7e1d3" d="M9 12h15v12H9z" />
      <circle cx="17" cy="18" r="4" fill="#91a6a2" />
      <path d="M9 8h6m5 0h3M9 28v2m15-2v2" />
    </>
  ),
};
export function Art({ kind }: { kind: SkuId | 'crate' }) {
  return (
    <svg
      aria-hidden="true"
      className="art"
      viewBox="0 0 32 32"
      fill="none"
      stroke="#504b39"
      strokeWidth="1.6"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {drawings[kind]}
    </svg>
  );
}
const iconPaths = {
  book: 'M4 4h13v15H5a2 2 0 0 1 0-4h12M7 4v11m3-7h4',
  save: 'M4 4h13l3 3v13H4z M8 4v6h8V4 M8 20v-6h8v6',
  reset: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  sun: 'M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2 M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  map: 'M3 3h18v18H3z M8 3v12h4V3m4 0v12h5M3 18h18',
  cart: 'M2 3h3l3 12h11l3-9H6 M9 20h1m7 0h1',
  dock: 'M3 15h18v5H3z M8 15V6h8v9m-5-9v4h2V6',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
};
export function Icon({ name }: { name: keyof typeof iconPaths }) {
  return (
    <svg className="icon" aria-hidden="true" viewBox="0 0 24 24">
      <path d={iconPaths[name]} />
    </svg>
  );
}
export function Quantity({
  value,
  change,
  label,
}: {
  value: number;
  change: (n: number) => void;
  label: string;
}) {
  return (
    <input
      className="quantity"
      aria-label={label}
      type="number"
      step="1"
      min="1"
      value={Number.isNaN(value) ? '' : value}
      onChange={(e) => change(e.currentTarget.valueAsNumber)}
    />
  );
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button onClick={close} aria-label="关闭">
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
