import { useState } from 'react';
import {
  SKUS,
  cartonStack,
  courseFleet,
  courseInventory,
  eveningReorder,
  type SkuId,
  type WarehouseState,
} from '@storage/game-core';

function Field({
  label,
  value,
  change,
  step = 1,
  min = 0,
}: {
  label: string;
  value: number;
  change: (n: number) => void;
  step?: number;
  min?: number;
}) {
  return (
    <label>
      {label}{' '}
      <input
        className="quantity"
        type="number"
        min={min}
        step={step}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => change(e.currentTarget.valueAsNumber)}
      />
    </label>
  );
}
const units = (n: number) => Number.isSafeInteger(n) && n >= 0;
function StackExample() {
  const [height, setHeight] = useState(4.5),
    [load, setLoad] = useState(5000),
    [crush, setCrush] = useState(100);
  const result = [height, load, crush].every((n) => Number.isFinite(n) && n >= 0)
    ? cartonStack(height, load, crush)
    : null;
  return (
    <details>
      <summary>堆垛：哪项约束先达到上限？</summary>
      <p>《储存规划》58–61 页：每箱 25 kg，底面积 0.25 m²，箱高 0.25 m。本例不改变经营货架。</p>
      <div className="form-line">
        <Field label="净高（m）" value={height} change={setHeight} step={0.01} />
        <Field label="地面承载（kg/m²）" value={load} change={setLoad} />
        <Field label="木箱承压（kg）" value={crush} change={setCrush} />
      </div>
      {result ? (
        <p>
          净高 {result.caps.净高} 层，承载 {result.caps.地面承载} 层，抗压 {result.caps.包装抗压}{' '}
          层。受{result.limits.join('和')}限制，可堆 {result.layers} 层，高 {result.heightM} m。
        </p>
      ) : (
        <p>请填写非负数。</p>
      )}
    </details>
  );
}
function FleetExample() {
  const [days, setDays] = useState([1, 2, 5, 2]);
  const result = days.every(units) ? courseFleet(days) : null;
  return (
    <details>
      <summary>叉车：需求波动时自备几台？</summary>
      <p>
        《装卸搬运》29 页：假设仅租缺口，作业 / 闲置 / 外租为 50 / 30 / 100
        元，无邻仓借贷。输入每档需求发生的天数构造分布，不使用未发生的园区订单。
      </p>
      <div className="form-line">
        {days.map((v, i) => (
          <Field
            key={i}
            label={`需 ${i} 台的天数`}
            value={v}
            change={(n) => setDays(days.map((old, j) => (i === j ? n : old)))}
          />
        ))}
      </div>
      {result ? (
        <>
          <p>
            临界分位 {result.fractile}，此分布建议自备 {result.recommended} 台。
          </p>
          <ul>
            {result.costs.map((cost, i) => (
              <li key={i}>
                自备 {i} 台：期望 {cost.toFixed(2)} 元/天
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>请填写非负整数，至少提供一天观察数据。</p>
      )}
    </details>
  );
}
export function CourseLab({
  warehouse,
  skuId,
  fill,
}: {
  warehouse: WarehouseState;
  skuId: SkuId;
  fill: (quantity: number) => void;
}) {
  const [daily, setDaily] = useState(4),
    [safety, setSafety] = useState(2),
    [lot, setLot] = useState(8);
  const inv = courseInventory(warehouse, skuId),
    sku = SKUS[skuId];
  const advice =
    Number.isFinite(daily) && daily >= 0 && units(safety) && units(lot) && lot > 0
      ? eveningReorder(inv.position, daily, sku.leadTimeDays, safety, lot)
      : null;
  return (
    <details className="ticket">
      <summary>晚间课程实验台（只读）</summary>
      <h3>{sku.name} · 补货点实验</h3>
      <p>
        《储存业务管理II》23–24 页。库存位置 {inv.position} 件 = 货架 {inv.shelf} + 月台 {inv.dock}{' '}
        + 在途 {inv.transit}。本实验不设欠交结转，开放订单不等于欠货。
      </p>
      <div className="form-line">
        <Field label="假设日均需求（件/天）" value={daily} change={setDaily} step={0.1} />
        <Field label="安全库存（件）" value={safety} change={setSafety} />
        <Field label="固定订货量 Q（件）" value={lot} change={setLot} min={1} />
      </div>
      {advice ? (
        <>
          <p>
            提前期 {sku.leadTimeDays} 天；补货点 r = {daily} × {sku.leadTimeDays} + {safety} ={' '}
            {advice.point} 件。
            {advice.suggestedUnits
              ? `位置已到达或低于补货点，建议订 ${advice.suggestedUnits} 件。`
              : '位置高于补货点，不建议订货。'}
          </p>
          {advice.suggestedUnits > 0 && (
            <button type="button" onClick={() => fill(advice.suggestedUnits)}>
              将建议量填入订货单
            </button>
          )}
        </>
      ) : (
        <p>请填写非负需求、安全库存整数和正整数订货量。</p>
      )}
      <small>只在晚间检查，不是连续盘点。填入建议不扣款，仍需确认标准订货。</small>
      <StackExample />
      <FleetExample />
    </details>
  );
}
