你是 `Store/storage` 项目的全栈仿真与前端工程师。请先完整阅读 `AGENTS.md`、`docs/ARCHITECTURE.md` 以及本次涉及的 `packages/game-core/src/`、`apps/web/src/` 文件，再按本任务单实现 **「波次合单拣选（摘果法 vs 播种法 · Batch Picking）」**。

> 沙箱约束：严禁改动 `vitest.config.ts`、`vite.config.ts`、`package.json` 或任何图片资源。若受限沙箱运行 `vitest` / `vite build` 遇到 esbuild `spawn EPERM`，禁止为了绕过沙箱去改配置文件；请在沙箱内确保 `npm run typecheck` 零错误，宿主督工会在完成后于宿主机实跑 `npm run format:check`、`npm run typecheck`、`npm test`、`npm run build` 并逐行审查 diff。

---

## 一、任务目标与单一事实口径

在保留现有 **按单摘果（`FULFILL_ORDER`）** 与 **自由市场（`SELL_TO_MARKET`）** 100% 兼容的基础上，新增 **波次合单拣选（`FULFILL_BATCH_ORDERS`）**，让玩家在白天发运阶段可以自由权衡「按单摘果」与「2–3 单波次合并播种」：

1. **合单范围**：一次波次支持选中 **`2` 至 `3` 张**互不重复的 `open` 客户订单（含老单与中标急单）。
2. **费用公式（反无脑全合的真实权衡）**：
   - 二次播种分拣费：`sortingFee = 6 * (orderIds.length - 1)`（2 单 `6` 元，3 单 `12` 元）；
   - 波次总拣选费：`fee = tripSteps(usedSlots) * max(usedSkus.handlingCostPerStep) + sortingFee`；
   - **策略张力来源**：
     - 同通道 / 同品 / 同重货合单可大幅省下重复进出通道的步数费；
     - 近门极小单（如 `A-2-01` 单发仅 4 步）合单会被 `6` 元分拣费反超；
     - 重货（`C-1`，`2 元/步`）与远端轻货（`A-1`，`1 元/步`）混拣会把整趟步数拉升至 `2 元/步`，合单反亏。
3. **叉车运力口径（方案 A：保第 7 章双仓博弈平衡）**：
   - 波次消耗的运力格 = **各选中订单 `calculateOrderWorkload` 之和**（不做运力减免，避免削弱向 B 仓借车与外租保底张力）；
   - 仍严格执行设备安全硬校验：`fleet.usedWorkloadSlots + totalWorkload <= availableCapacitySlots(fleet)`，不足返回 `ERR_INSUFFICIENT_CAPACITY`；
   - 整波记为 **`pickingTrips += 1`**（1 趟合拣完成多单），压低 `totalSteps` 以正向回馈 14/28 天「储位规划与作业效率」评分。

---

## 二、反过度防御编程铁律（Codex 强制约束，违反即打回）

必须逐条遵守 `AGENTS.md §2` 及以下针对本任务的硬红线：

1. **严禁静默修正、截断或兜底非法入参**：
   - `orderIds.length < 2`、`orderIds.length > 3`、含重复 `orderId` → 必须原样返回 `ERR_INVALID_BATCH`；**禁止**自动去重（`[...new Set(orderIds)]`）、**禁止** `.slice(0, 3)` 截断、**禁止** 1 单时静默降级走 `FULFILL_ORDER`。
   - 含不存在订单或非 `open` 订单 → 必须返回 `ERR_ORDER_NOT_FOUND` / `ERR_ORDER_NOT_OPEN`，**禁止**过滤掉无效单后继续执行。
   - `picks` 含非法数量、重复货位、库存不足或未精确配齐 → 原样返回对应错误码，**禁止**静默 clamp 数量或自动补拣未选货位。
   - `compareBatchPicking(state, orderIds, picks)` 必须**只**评估调用方显式传入的 `picks`；若 `picks` 无法完成合单或库存不足以单发，直接返回 `null`；**禁止**在函数内部偷偷回退到 FIFO 估算（前端需要展示“FIFO 参考预估”时，由调用方显式调用 `recommendBatchFifoPicks` 后传入 `compareBatchPicking`）。
2. **严禁冗余防御性样板代码**：
   - TypeScript 已保证的内部类型（`GameState`、`WarehouseState`、`CustomerOrder`、`Pick[]`）**禁止**写 `if (!state)`、`if (!warehouse)`、`action?.payload?.orderIds ?? []`、重复 `Array.isArray` 或无意义的 `try/catch`。
   - 仅在外部反序列化边界（`parkStorageAdapter.ts`、`storageAdapter.ts`）做一次严格 schema 校验。
3. **严禁过度抽象与提前造空壳**：
   - **禁止**新建 `PickingStrategy` 抽象基类、策略工厂、`WavePlanner` 类、通用事件总线，或为未来“越库直发 / S-shape 路径”预留空分支与配置开关。
   - 直接在现有 `outbound.ts`、`operations.ts`、`DispatchClipboard.tsx` 中用简洁纯函数实现即可。
4. **严禁前后端越界算账与范围外修改**：
   - `apps/web` **严禁**自行计算行走步数、搬运单步费率、二次分拣费、总拣选费或单发对比差值——所有金额与步数必须 100% 调用 `@storage/game-core` 导出的纯函数（`previewOutbound`、`compareBatchPicking`、`calculateOrderWorkload`、`orderRevenue`）。
   - **禁止**修改 `fleetTraffic.ts` 内部碰撞与区块锁算法（只需在 `parkUi.ts` 把 `FULFILL_BATCH_ORDERS` 接入现有 `enqueueTransportOrder(..., { kind: 'outbound', ... })` 即可）。
   - **禁止**改动现有 `FULFILL_ORDER`、`SELL_TO_MARKET`、邻居 AI、日结结算顺序或已有测试断言。

---

## 三、分模块详细设计

### 1. 文档先行：`docs/ARCHITECTURE.md`

- 在 `§3.5 第 3 条` 中将「出库通道 A」扩展为 `FULFILL_ORDER`（按单摘果）与 `FULFILL_BATCH_ORDERS`（2–3 单波次合单播种），写明 `sortingFee = 6 * (orderIds.length - 1)`、`fee = tripSteps * maxRate + sortingFee` 与 `ERR_INVALID_BATCH`。
- 在 `§4.3 第 3 条（dispatch）` 中补充 `FULFILL_BATCH_ORDERS`、总运力格为各选中订单之和、`pickingTrips += 1` 及只读 `recommendBatchFifoPicks` / `compareBatchPicking` 预览口径。

### 2. 纯 TS 仿真内核：`packages/game-core`

严禁引入 React / DOM / Node 专属 API，保持 100% 确定性与前后端同构。

1. **`src/config/economy.ts`**
   - 在 `ECONOMY` 新增：
     - `batchMaxOrders: 3`
     - `batchSortingFeePerExtraOrder: 6`
2. **`src/core/types.ts`**
   - `OutboundAction` 新增：
     `| Command<'FULFILL_BATCH_ORDERS', { orderIds: readonly string[]; picks: readonly Pick[] }>`
   - `DomainEvent` 新增：
     `| { type: 'BATCH_ORDERS_FULFILLED'; orderIds: string[]; revenue: number; tripSteps: number; sortingFee: number; fee: number }`
   - `ActionErrorCode` 新增：`| 'ERR_INVALID_BATCH'`
3. **`src/core/rules/outbound.ts`**
   - 抽提并导出共享校验函数 `resolveOutboundOrders(warehouse, action)`（供 `previewOutbound` 与 `parkOutbound` 共用，保证错误码优先级完全一致、零重复逻辑）：
     - `SELL_TO_MARKET` → `{ ok: true, orders: [] }`；
     - `FULFILL_ORDER` → 校验存在（`ERR_ORDER_NOT_FOUND`）与 `open`（`ERR_ORDER_NOT_OPEN`）；
     - `FULFILL_BATCH_ORDERS` → 先校验 `2 <= orderIds.length <= ECONOMY.batchMaxOrders` 与无重复 ID（否则 `ERR_INVALID_BATCH`），再逐一校验存在与 `open`。
   - `OutboundPreview` 新增 `sortingFee: number`（单笔订单与自由市场恒为 `0`，波次合单为 `ECONOMY.batchSortingFeePerExtraOrder * (orders.length - 1)`），`fee = tripSteps * maxRate + sortingFee`。
   - `previewOutbound` 支持 `FULFILL_BATCH_ORDERS`：
     - 按 SKU 汇总所有选中订单需求；
     - `draft` 模式下允许少拣（但不允许超拣任一 SKU），营收在 `complete` 时为全部选中订单 `orderRevenue` 之和，未配齐时逐行分摊计算（与 `FULFILL_ORDER` 整元余数口径一致）；
     - FIFO/FEFO 审计基于合并扣减后的货架余量一次性执行。
   - `outbound` 支持 `FULFILL_BATCH_ORDERS`：
     - 复用 `shipPicks` 扣库存、加营收、扣 `preview.fee`、记 `totalSteps` / `pickingFees` / `fifoViolations`；
     - 将 `orderIds` 对应订单全部置为 `status: 'fulfilled'`；
     - 发出 `FIFO_VIOLATION`（如有）与 `BATCH_ORDERS_FULFILLED`。
   - 新增并导出纯函数 `compareBatchPicking(state, orderIds, picks): BatchComparison | null`：
     - 返回类型 `BatchComparison`：`{ soloSteps, soloFee, batchSteps, batchTravelFee, sortingFee, batchTotalFee, savedSteps, savedFee }`；
     - 先用 `previewOutbound(state, batchAction)`（非 draft 严格模式）校验 `picks` 已完整合法匹配该波次，失败直接返回 `null`；
     - 在浅拷贝的槽位余量 `Map<SlotId, number>` 上，按 `orderIds` 顺序为每张订单模拟单笔 FEFO/FIFO 拣货并累加 `soloSteps` 与 `soloFee`（若任一单无法从剩余库存满足，返回 `null`）；
     - 计算 `savedSteps = soloSteps - batchSteps`、`savedFee = soloFee - batchTotalFee`。
4. **`src/core/engine.ts`**
   - `execute` 的 `switch` 将 `FULFILL_BATCH_ORDERS` 路由至 `outbound(state, action)`；
   - `copyCommand` 为 `FULFILL_BATCH_ORDERS` 深拷贝 `orderIds: [...copy.payload.orderIds]` 与 `picks`。
5. **`src/core/park/rules.ts` & `src/core/park/operations.ts`**
   - `rules.ts`：`executePark` 允许 `dispatch` 阶段执行 `FULFILL_BATCH_ORDERS` 并交给 `parkOutbound`；其他阶段返回 `ERR_WRONG_PHASE`。
   - `operations.ts`：`parkOutbound` 对 `FULFILL_ORDER` 和 `FULFILL_BATCH_ORDERS` 统一先调 `resolveOutboundOrders`（确保 `ERR_INVALID_BATCH` / `ERR_ORDER_NOT_FOUND` / `ERR_ORDER_NOT_OPEN` 先于运力校验触发），累加全部选中订单的 `calculateOrderWorkload`，校验 `fleet.usedWorkloadSlots + workload <= availableCapacitySlots(fleet)`，通过后再调用 `outbound` 并记录 `usedWorkloadSlots += workload`、`handledUnits`、`pickedUnits`、`pickingTrips: 1`。
6. **`src/core/park/evaluation.ts` & `src/index.ts`**
   - `evaluation.ts` 新增导出 `recommendBatchFifoPicks(state, orders)`（复用 `fifoPicksForItems(wh, orders.flatMap(o => o.items))`）。
   - `src/index.ts` 导出 `compareBatchPicking`、`type BatchComparison`、`recommendBatchFifoPicks`。

### 3. 持久化与存档重放：`apps/web/src/persistence/`

1. **`parkStorageAdapter.ts`**：`payloadSchema` 增加 `case 'FULFILL_BATCH_ORDERS': return { orderIds: (v) => Array.isArray(v) && v.every(id), picks };`（具体业务上下界由随后的 `dispatchAction` 重放校验）。
2. **`storageAdapter.ts`**：`payloads` 增加 `FULFILL_BATCH_ORDERS: fields({ orderIds: list(id), picks })`。

### 4. 前端实景夹板与车队联动：`apps/web/src/`

1. **`parkUi.ts`**：
   - `recordFleetAction` 识别 `FULFILL_BATCH_ORDERS` 与 `BATCH_ORDERS_FULFILLED` 事件，将 `action.payload.picks` 推入现有 `enqueueTransportOrder(sim, { kind: 'outbound', neighbor: false, receipt: ..., lots: ... })`，实现 **1 台叉车沿合并路线一次铲完多单货箱并运回月台** 的真实动画，飘字文案示例：`波次装车 (2单) +¥640 · 14步`。
2. **`App.tsx`**：
   - `dispatchMode` 扩展为 `'order' | 'batch' | 'market'`；
   - 新增状态 `batchOrderIds: string[]`（从 `openOrders` 派生出有效 `selectedBatchOrders`，切入 `'batch'` 且当前不足 2 单时自动预选前 2 张开放订单，方便上手）；
   - `outboundAction` 在 `dispatchMode === 'batch' && selectedBatchOrders.length >= 2` 时构造 `FULFILL_BATCH_ORDERS` 预览动作；
   - `pickingOrderDemand` 与 `recommendedSlotIds` 同步支持 `batch` 模式（分别合并 `selectedBatchOrders` 需求与调用 `recommendBatchFifoPicks`）；
   - `handlePickSlot` 在 `batch` 模式下按合并后的剩余缺口自动计算单格默认拣货量；
   - `handleDispatchSubmit` 成功提交波次后清空 `picks` 并剔除已完成订单；
   - `receipt()` 补充 `BATCH_ORDERS_FULFILLED` 提示文案（含合单数、步数、搬运费与分拣费）；
   - 操作说明弹窗（`guide`）第 3 条补充一句波次合单提示。
3. **`stations/DispatchClipboard.tsx` & `style.css`**：
   - 顶部页签改为 3 列：`按单摘果` | `波次合单` | `自由市场`（`.clipboard-tabs` 改为 `grid-template-columns: repeat(3, 1fr)`）；
   - 在「波次合单」页签中：
     - 若开放订单不足 2 张，显示简洁提示「当前不足 2 张待发订单，请切回『按单摘果』」；
     - 订单胶囊支持多选切换（勾选态显示 `☑`，未选显示 `☐`，已选满 3 单时禁用其余未选胶囊，每个胶囊展示单名、运力格与营收）；
     - 合并工单卡显示：`已选 N 单 · 总运力 W 格 · 总营收 ¥R`、合并 SKU 需求核对清单、`★ FIFO 推荐` 开关；
     - **实时单发对比条（全部来自 `compareBatchPicking`，零前端算账）**：
       - 当 `preview?.ok && preview.complete` 时，以玩家实际 `picks` 调用 `compareBatchPicking`，标题标注「本趟实测 vs 单发」；
       - 否则（尚未点齐货箱时），若 `selectedBatchOrders.length >= 2`，显式调用 `recommendBatchFifoPicks` 得到参考拣货单后传入 `compareBatchPicking`，标题标注「FIFO 参考预估 vs 单发」；
       - 展示清晰盈亏结论：`savedFee > 0` 绿条（`省 X 步 · 净省 ¥D`）、`savedFee === 0` 中性条（`省 X 步 · 费用打平`）、`savedFee < 0` 琥珀/红警示条（`反贵 ¥|D|，建议拆单或避开重货混拣`）；
     - 预览区明确拆分显示：`往返 X 步 · 搬运 ¥A + 分拣 ¥B = ¥Total`；
     - 保留并兼容现有的运力不足预警（`.clipboard-capacity-alert`）：在 `batch` 模式下按已选订单的总运力格之和与 `remainingSlots` 比对，不足时同样展示警示并禁用发运按钮（文案「运力不足 · 请先租车或借车」）；
     - 底部按钮文案：`派叉车波次发运 (N 单)`，仅在 `phase === 'dispatch' && selectedBatchOrders.length >= 2 && !capacityShort && preview?.ok && preview.complete` 时启用。
   - 保持 1280×720 与 1440×900 视口下右侧夹板无横向溢出、不裁边，延续现有星露谷暖橡木 + 羊皮纸视觉风格。

---

## 四、必须配套的自动化测试（手算算例 + 边界错误码）

1. **`packages/game-core/src/__tests__/outbound.test.ts`**：
   - **同通道/冷藏合单省钱算例**：手算两张均涉及 `B-1-01`（或 `A-1`）订单的步数、搬运费、`sortingFee = 6`、总费及 `compareBatchPicking` 返回精确正数 `savedSteps` / `savedFee`；
   - **近门极小单反亏算例**：两张均只取 `A-2-01`（往返 4 步）的订单，验证单发 `4 + 4 = 8` 元 vs 合单 `4 + 6 = 10` 元，`savedFee === -2`；
   - **重货混远端轻货反亏算例**：`C-1` 重货单（`2 元/步`）+ `A-1` 轻货单（`1 元/步`），验证整趟按 `2 元/步` 计费导致 `savedFee < 0`；
   - **双 `C-1` 重货合单大省算例**：验证 `savedFee > 0` 且两单同时变为 `fulfilled`、触发 `BATCH_ORDERS_FULFILLED`；
   - **非法波次硬拒绝（状态不变）**：0 单 / 1 单 / 4 单 / 重复单号 → `ERR_INVALID_BATCH`；不存在单号 → `ERR_ORDER_NOT_FOUND`；已发订单 → `ERR_ORDER_NOT_OPEN`；错拣漏拣 → `ERR_ORDER_MISMATCH`。
2. **`packages/game-core/src/__tests__/park-day.test.ts`**：
   - 园区 `dispatch` 阶段执行 `FULFILL_BATCH_ORDERS`：验证 `usedWorkloadSlots` 精确增加各单运力格之和、`pickingTrips` 只加 `1`、`day` 结算账本一致、`replayParkActions` 确定性重放通过；
   - 验证运力不足硬拒绝 `ERR_INSUFFICIENT_CAPACITY`、非 `dispatch` 阶段硬拒绝 `ERR_WRONG_PHASE`。
3. **`apps/web/src/persistence/__tests__/parkStorageAdapter.test.ts`**：
   - 验证包含 `FULFILL_BATCH_ORDERS` 命令的存档经 `exportJson` → `importJson` 完整通过快照逐字段重放校验（并在 `storageAdapter.test.ts` 同步补测经典模式 `FULFILL_BATCH_ORDERS` 校验）。

---

## 五、交付与验收门禁

完成后请检查以下项并汇报改动清单（宿主机将复测全部门禁并在真实浏览器验收 1440×900 与 1280×720）：

1. `npm run typecheck`（`game-core` + `web` 全部 0 错误）；
2. `npm run format:check`（符合 Prettier 格式规范）；
3. `npm test`（`game-core` + `web` 全量测试通过）；
4. `npm run build`（生产构建退出码 0）。
