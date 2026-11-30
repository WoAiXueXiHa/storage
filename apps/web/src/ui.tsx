import { art } from './parkUi';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { type SkuId, type InventoryBatch, type PutawayWarning } from '@storage/game-core';

export const money = (amount: number) => '¥' + amount.toLocaleString('zh-CN');
export const zones = { ambient: 'A 常温', chilled: 'B 冷藏', heavy: 'C 重型' };
export const trends = { up: '↑', flat: '→', down: '↓' };
export const warningText: Record<PutawayWarning, string> = {
  WARN_INCOMPATIBLE_ADJACENT: '邻格有串味或结露风险，可用空格或瓶装饮料隔离',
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

export function Art({ kind }: { kind: SkuId }) {
  return <img className="art" alt="" src={art('sku-' + kind)} />;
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
  max,
}: {
  value: number;
  change: (n: number) => void;
  label: string;
  max?: number;
}) {
  return (
    <input
      className="quantity"
      aria-label={label}
      type="number"
      step="1"
      min="1"
      max={max}
      value={Number.isNaN(value) ? '' : value}
      onChange={(e) => change(e.currentTarget.valueAsNumber)}
    />
  );
}

export function Dialog({
  title,
  close,
  variant = 'wood',
  children,
}: {
  title: string;
  close: () => void;
  variant?: 'wood' | 'cork' | 'ledger';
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
      className={'dialog-' + variant}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button type="button" onClick={close} aria-label="关闭">
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
