# Codex 开发协议：M7–M9 部分已实现功能全量补全契约

你是 `Store/storage` 项目的全栈仿真与前端工程师。在开始任何编码前，请先完整阅读仓库根目录的 `AGENTS.md`、`docs/ARCHITECTURE.md`、`docs/ROADMAP.md` 以及本次涉及的 `packages/game-core/src/`、`apps/web/src/` 源码，严格按本协议分阶段实现 **M7（出入库与拣货进阶）、M8（商品互容与气象养护）、M9（储位动态优化与竖向扩建）**。

> **沙箱与红线声明**：
>
> 1. **严禁**修改 `vitest.config.ts`、`vite.config.ts`、`package.json` 或 `apps/web/public/art/` 下的任何二进制图片资源。
> 2. 若受限沙箱运行 `vitest` / `vite build` 遇到 esbuild `spawn EPERM`，**严禁**为了绕过沙箱改动构建或测试配置；请在沙箱内实跑 `npm run typecheck` 确保全仓类型零错误，宿主督工将在宿主机实跑 `npm run format:check`、`npm run typecheck`、`npm test`、`npm run build` 及双视口浏览器验收，并逐行审查 `git diff`。

---

## 一、全局架构与反过度防御铁律（违反即打回）

必须逐条遵守 `AGENTS.md §2–§3` 及以下刚性契约：

### 1.1 反过度防御编程红线

1. **严禁静默吞错、截断、去重或自动兜底非法入参**：
   - 越库批次不存在、数量超批次余量、重复指定同一 `batchId` / `slotId`、已质检批次重复质检、移库源与目标相同、移库超目标有效容量、已升级设施重复升级、现金不足、阶段不符——**必须原样返回明确的 `ActionFailure`（`{ ok: false, error: { code, message } }`），且 `GameState` 保持完全不变**。
   - **禁止**把超量参数 `Math.min` 截断后假装成功，**禁止**对重复 ID 做 `[...new Set(...)]` 静默去重，**禁止**在 `routing: 's-shape'` 非法入参时静默回退为 `'return'`。
2. **严禁冗余防御性样板代码**：
   - TypeScript 编译期已保证的内部对象（`GameState`、`ParkState`、`WarehouseState`、`CustomerOrder`）**禁止**编写 `if (!state)`、`action?.payload?.picks ?? []`、多余 `Array.isArray` 或内部纯函数 `try/catch`。
   - 只在外部反序列化边界（`parkStorageAdapter.ts`、`storageAdapter.ts`）做一次严格 schema 校验。
3. **严禁过度抽象与空壳模式**：
   - **禁止**创建 `RoutingStrategyFactory`、`InspectionPipeline`、`WeatherEngine` 类继承体系或通用事件总线；全部采用扁平、无副作用的纯函数实现。
4. **严禁前后端越界算账**：
   - `apps/web` **严禁**自行计算 S-shape 步数、越库分拨费、抽检赔付额、湿度涨跌、移库步数、扩容后单格上限或 EIQ 指标；所有业务数值与预览结果必须 100% 调用 `@storage/game-core` 导出的纯函数。
   - **禁止**修改 `apps/web/src/scene/fleetTraffic.ts` 内部的碰撞包络与 `ZoneLockTable` 互斥锁算法（仅在 `parkUi.ts` 中将越库与移库动作映射为标准 `enqueueTransportOrder` 任务）。

### 1.2 现有 130 项单测零回归兼容契约（核心架构约束）

1. **经典单仓结构冻结**：
   - `SKU_IDS` 保持现有 6 种商品（`drink`, `snack`, `milk`, `cherry`, `oil`, `appliance`）不变；
   - `WarehouseState`（7 个键）与 `InventoryBatch`（6 个键）的对象键集合**不得增删**，确保 `storageAdapter.ts`（`formatVersion: 1`）与既有单仓测试 100% 零改动通过；
   - 所有 M7–M9 的园区扩展状态统一挂载在 `ParkState` 下。
2. **随机游标严格物理隔离**：
   - **严禁**在 `generateDay`、`generateParkDay` 的既有 `rngState` 与 `marketRngState` 调用链中插入任何新增 `randomInt` 调用（确保 `createParkState(3)` 等全部既有测试的订单、暗标、结算金额与重放快照一字不差！）。
   - 在 `ParkState` 新增独立游标 `envRngState: number`，于 `initializePark` 中按 `((seed >>> 0) ^ 0x9e3779b9) >>> 0` 初始化，专用于驱动**天气序列**与**早班到货批次质检属性**。
   - **Day 1 初始底货保护**：Day 1 开局自带的在架底货与初始 `staging`（`player-initial-snack`、`player-initial-cherry` 等）固定标记为 `{ tag: 'clean', hiddenDefects: 0, sampleDetects: false, inspected: false }`，仅从 **Day 2 起经 `SLEEP_NEXT_DAY` 早班到货的新批次** 按 `envRngState` 抽取运单风险，确保首日既有测试账本 100% 不变。
3. **双存档适配器精确键校验适配**：
   - 注意 `parkStorageAdapter.ts` 的 `matches(value, schema)` 与 `storageAdapter.ts` 的 `fields(schema)` 均强制要求**实际对象键数量精确等于 schema 键数量**。
   - 对带有可选字段的命令（如 `FULFILL_ORDER` / `FULFILL_BATCH_ORDERS` / `SELL_TO_MARKET` 新增可选 `stagingPicks` 与 `routing`），命令构造与 `copyCommand` 只在调用方显式传入时保留该键，且两个 Adapter 的 schema 必须用 `Object.hasOwn(p, ...)` 动态匹配可选键！

---

## 二、M7 规格：出入库与拣货进阶闭环（第 4、5 章）

### 2.1 S-shape 穿越路径 vs Return 折返路径（`packages/game-core/src/core/pathing.ts`）

激活 `config/layout.ts` 已导出的 `REAR_CROSS_AISLE_Y = 5`（前横干道 `y = 1`，后横干道 `y = 5`，月台 `DOCK = (4, 0)`）：

1. **类型定义（`types.ts`）**：
   - `export type RoutingPolicy = 'return' | 's-shape';`
2. **路径算法（`pathing.ts`）**：
   - 保留 `calculateTripPath(slots)` 与 `calculateTripSteps(slots)` 默认代表 `'return'`，向后兼容。
   - 新增 `calculateSShapePath(slots: readonly AccessPoint[]): Point[]`：
     - 空数组抛 `RangeError`（与 `calculateTripPath` 一致）；
     - 按 `accessX` 升序收集命中巷道列表 `aisles = [x_0, x_1, ..., x_{k-1}]`，并记录每条巷道的最大深度 `maxY(x_i)`；
     - 若 `k === 1`（单巷道无跨巷穿越必要）：退化为前横干道折返 `(4,0) -> (4,1) -> (x_0,1) -> (x_0, maxY(x_0)) -> (x_0,1) -> (4,1) -> (4,0)`；
     - 若 `k >= 2`：
       - 从 `(4,0) -> (4,1) -> (x_0, 1)` 出发，维护当前所在横干道 `curY`（初值 `1`）；
       - 对前 `k - 1` 条巷道（`i = 0 .. k - 2`）：
         - 若 `curY === 1`，整巷穿至 `(x_i, 5)`，更新 `curY = 5`，再横移至 `(x_{i+1}, 5)`；
         - 若 `curY === 5`，整巷穿至 `(x_i, 1)`，更新 `curY = 1`，再横移至 `(x_{i+1}, 1)`；
       - 对最后一条巷道 `x_{k-1}`：
         - 若 `curY === 5`（即偶数条命中巷道），整巷穿回前横干道 `(x_{k-1}, 1)`；
         - 若 `curY === 1`（即奇数条命中巷道，`k = 3`），采用标准尾巷折返：`(x_{k-1}, 1) -> (x_{k-1}, maxY(x_{k-1})) -> (x_{k-1}, 1)`；
       - 最后沿前横干道返回 `(4, 1) -> (4, 0)`（相邻重合点去重，与 `visit` 辅助函数一致）。
   - 新增 `calculateRoutePath(slots: readonly AccessPoint[], routing: RoutingPolicy = 'return'): Point[]` 与 `calculateRouteSteps(slots: readonly AccessPoint[], routing: RoutingPolicy = 'return'): number`。
   - 新增只读对比函数 `compareRouting(slots: readonly AccessPoint[]): { returnSteps: number; sShapeSteps: number; recommended: RoutingPolicy; savedSteps: number }`（`savedSteps = returnSteps - sShapeSteps`，`sShapeSteps < returnSteps` 时推荐 `'s-shape'`，否则推荐 `'return'`）。

### 2.2 越库直发（Cross-Docking，`outbound.ts` & `economy.ts`）

允许客户订单（`FULFILL_ORDER`、`FULFILL_BATCH_ORDERS`）直接动用月台 `staging` 批次发运，免去“先上架再下架”的双倍巷道步数：

1. **经济常量（`config/economy.ts`）**：
   - `crossDockFeePerBatch: 3`（每动用 1 个月台暂存批次收取 `3` 元月台分拨理货费；若仓库已解锁 M9 `dock_canopy` 升级，每日前 2 批越库免收该分拨费）。
2. **类型与动作扩展（`types.ts`）**：
   - `export interface StagingPick { readonly batchId: string; readonly quantity: number; }`
   - 扩展 `OutboundAction`：
     - `FULFILL_ORDER`: `{ orderId: string; picks: readonly Pick[]; stagingPicks?: readonly StagingPick[]; routing?: RoutingPolicy }`
     - `FULFILL_BATCH_ORDERS`: `{ orderIds: readonly string[]; picks: readonly Pick[]; stagingPicks?: readonly StagingPick[]; routing?: RoutingPolicy }`
     - `SELL_TO_MARKET`: `{ picks: readonly Pick[]; routing?: RoutingPolicy }`（自由市场仅卖在架库存，不支持 `stagingPicks`）。
   - `ActionErrorCode` 新增：`| 'ERR_DUPLICATE_BATCH' | 'ERR_INVALID_ROUTING'`。
   - `OutboundPreview` 新增字段：`crossDockFee: number`、`routing: RoutingPolicy`（为兼容旧测试对经典严格预览可枚举属性的断言，当未传 `stagingPicks` 且未传 `routing` 时，像 `sortingFee` 一样用 `Object.defineProperty` 将新增辅助字段设为 `enumerable: false`；`draft` 模式可直接暴露）。
3. **校验与计费规则（`outbound.ts`）**：
   - 若传入 `routing` 且值非 `'return' | 's-shape'`，返回 `ERR_INVALID_ROUTING`；
   - `picks.length + (stagingPicks?.length ?? 0) === 0` 时返回 `ERR_EMPTY_PICKS`；
   - 校验 `stagingPicks`：重复 `batchId` → `ERR_DUPLICATE_BATCH`；数量非正整数 → `ERR_INVALID_QUANTITY`；`warehouse.staging` 中找不到 `batchId` → `ERR_BATCH_NOT_FOUND`；`quantity > batch.quantity` → `ERR_INSUFFICIENT_STOCK`；
   - **纯越库零步数**：若 `picks.length === 0` 且仅使用 `stagingPicks`，则 `tripPath = [{ ...DOCK }]`、`tripSteps = 0`；否则按 `calculateRoutePath(usedSlots, routing)` 计算货架步数，且 `maxRate` 仅取**在架 `picks` 所涉 SKU** 的最大 `handlingCostPerStep`！
   - **越库分拨费**：设本次越库批次数 `m = stagingPicks?.length ?? 0`。经典模式或未解锁 `dock_canopy` 时 `crossDockFee = m * ECONOMY.crossDockFeePerBatch`；已解锁 `dock_canopy` 时扣除当日剩余免单额度 `freeLeft = Math.max(0, 2 - park.activity[owner].crossDockBatches)`，`crossDockFee = Math.max(0, m - freeLeft) * ECONOMY.crossDockFeePerBatch`。
   - **总费用**：`fee = tripSteps * maxRate + sortingFee + crossDockFee`。
   - **FIFO/FEFO 审计**：将 `picks` 与 `stagingPicks` 合并计算各 SKU 被拣走总量；仅当某 SKU 货架上仍留有比本次所选批次优先级更高（`remainingDays` 更短，或相等时 `receivedDay` 更早）的余量时，记 `FIFO_VIOLATION`。
   - **扣减库存**：`shipPicks` 同步扣减 `warehouse.slots` 与 `warehouse.staging` 对应批次余量（扣完移除，部分扣减保留原 `batchId` 更新余量），发运运力格 `calculateOrderWorkload` 规则不变。

### 2.3 入库质检与次品索赔闭环（`packages/game-core/src/core/park/quality.ts`）

1. **类型定义（`types.ts`）**：
   - `export type ManifestTag = 'clean' | 'bumpy' | 'damp';`
   - `export type InspectionMode = 'sample' | 'full';`
   - `export interface LotQuality { tag: ManifestTag; hiddenDefects: number; sampleDetects: boolean; inspected: boolean; }`
   - `ParkState` 新增：`lotQuality: Record<string, LotQuality>`（键为 `batchId`）。
   - `ParkDailyActivity` 新增：`inspectionSpend: number; supplierCompensation: number; qualityPenalties: number; crossDockBatches: number;`
   - `ParkAction` 新增：`Command<'INSPECT_BATCH', { batchId: string; mode: InspectionMode }>`。
   - `ParkEvent` 新增：
     `| { type: 'BATCH_INSPECTED'; batchId: string; mode: InspectionMode; defectsFound: number; refund: number; bonus: number }`
   - `ActionErrorCode` 新增：`| 'ERR_ALREADY_INSPECTED' | 'ERR_INVALID_INSPECTION_MODE'`。
2. **生成与传播规则**：
   - **早班到货生成（Day >= 2，`SLEEP_NEXT_DAY`）**：对每批早班到货 `batch`，推进 `envRngState` 抽取 `[0, 99]`：
     - `0..64`（65%）：`tag = 'clean'`, `hiddenDefects = 0`；
     - `65..84`（20%）：`tag = 'bumpy'`，再抽 `defects = batch.quantity >= 2 ? randomInt(1, Math.max(1, Math.floor(batch.quantity * 0.25))) : 0`；
     - `85..99`（15%，若当日为 `rainy` 则扩为 `65..99` 中的后 25%）：`tag = 'damp'`，同样抽取 `1..floor(qty * 0.3)` 件次品；
     - 同时预抽 `sampleDetects = randomInt(0, 99) < 80`（抽检 80% 检出率）。
   - **应急现货 `BUY_SPOT`**：门口高价现挑现货固定生成 `{ tag: 'clean', hiddenDefects: 0, sampleDetects: false, inspected: true }`。
   - **拆分上架继承**：当月台含 `hiddenDefects > 0` 且未经检出剔除的批次执行部分 `PUTAWAY`（生成新 `shelfBatch.batchId`）或邻仓交易 `transferStock` 时，按件数比例 `Math.round(hiddenDefects * movedQty / totalQty)` 确定性分摊 `hiddenDefects` 到新 `batchId`，确保次品不会因拆批凭空消失或翻倍。
3. **执行质检（`INSPECT_BATCH`）**：
   - 仅允许在 `morning` 或 `dispatch` 阶段对当前 `warehouse.staging` 中的批次执行；
   - 校验：`mode` 非 `'sample' | 'full'` → `ERR_INVALID_INSPECTION_MODE`；批次不在 `staging` → `ERR_BATCH_NOT_FOUND`；`lotQuality[batchId]?.inspected === true` → `ERR_ALREADY_INSPECTED`；
   - 检验人工费：`fee = mode === 'sample' ? 4 : 10` 元（现金不足返回 `ERR_INSUFFICIENT_CASH`）；
   - 检出判定：
     - 若 `hiddenDefects > 0` 且（`mode === 'full'` 或 `sampleDetects === true`），检出全部 `defectsFound = hiddenDefects` 件次品：
       - 从 `staging` 该批次中剔除 `defectsFound` 件（若整批全为次品则移除该批次）；
       - 供应商退赔：退回次品原进货款 `refund = defectsFound * batch.unitCost`，并按 `bonus = Math.ceil(refund * 0.25)` 支付供应商违约补偿金，合计 `cash += refund + bonus - fee`；
       - 更新该批次 `hiddenDefects = 0, inspected = true`。
     - 若无次品或抽检漏检（`mode === 'sample' && !sampleDetects`）：`defectsFound = 0`，`cash -= fee`，标记 `inspected = true`（每批限检一次，防止无限刷 `sample`）。
4. **免检/漏检出库后果**：
   - 当 `FULFILL_ORDER` 或 `FULFILL_BATCH_ORDERS` 发出的批次中含有残留 `hiddenDefects > 0`（按发出件数占该批当前件数向上取整折算发出次品件数 `shippedDefects`）：
     - 扣减对应批次剩余 `hiddenDefects`；
     - 立即结算客户质量退赔金：`claim = Math.round(shippedDefects * avgOrderUnitPrice * 2.5)`，从 `warehouse.cash` 扣除（允许扣至负现金触发经营压力，不阻断已成交出库），累加 `park.activity[owner].qualityPenalties += claim`；
   - 当通过 `NEGOTIATE_NEIGHBOR`（`sell_expiring`）或 `RESPOND_NEIGHBOR_REQUEST` 把含次品货物卖给 B 仓且 `shippedDefects > 0` 时：若 B 仓为 `reciprocal`（林叔），额外触发 `trust -= 25`！

---

## 三、M8 规格：商品互容隔离与气象保管养护（第 6 章）

### 3.1 货架相邻互容隔离规则（串味沾污 & 结露返潮）

不新增图片或第 7 种 SKU，直接基于现有 6 种商品的真实理化性质建立相邻互容约束（对应课件第 3 章 p24、第 6 章 p5 & p19）：

1. **物理相邻定义 `areSlotsAdjacent(a: SlotId, b: SlotId): boolean`**：
   - 仅**同一巷道（`A-1`、`A-2`、`B-1`、`C-1` 前缀相同）**内的货格可能发生近距气味/结露传导（不同巷道间有背板/通道/冷库隔墙阻隔，互不影响）：
     - 同排正对或同列前后紧邻：设格序号 `p, q ∈ {1..6}`（左列 `1,3,5`，右列 `2,4,6`），当同列相邻 `Math.abs(p - q) === 2` 或同排紧邻 `Math.floor((p - 1) / 2) === Math.floor((q - 1) / 2)` 时视为相邻。
2. **两类互容冲突对 `isIncompatiblePair(skuA: SkuId, rackA: RackType, skuB: SkuId, rackB: RackType): boolean`**：
   - **油脂挥发串味**：`oil`（整托粮油桶）与易吸附鲜食/茶点（`snack`、`milk`、`cherry`）在同巷道相邻存放（例如将 `snack` / `cherry` 混放入 `C-1` 重型架紧挨 `oil`）；
   - **生鲜错放结露返潮**：错放在**非冷藏架**（`ambient` 或 `heavy`）上的低温生鲜（`milk`、`cherry`）表面结露，与怕潮纸盒/电器（`snack`、`appliance`）在同巷道相邻存放（在 `B-1` 恒温冷藏库内无结露冲突）。
3. **预警与过夜惩罚**：
   - `PutawayWarning` 新增 `| 'WARN_INCOMPATIBLE_ADJACENT'`：`previewPutaway` 与 `putaway` 检测目标格与同巷道已占用相邻格构成冲突对时，返回该警告（不硬拒绝，保留应急塞货自由，由玩家用 `drink` 瓶装水或空位做隔离带）；
   - 日结 `SETTLE_EVENING` 时：若在架批次存在互容冲突邻居，受污染的 `snack` / `milk` / `cherry` 当夜额外扣减保质期 `-1` 天，受结露波及的 `appliance` 收取 `8` 元除潮维护费，并记入 `ParkDailyActivity.compatibilityViolations` 纳入五维「库存养护」评分。

### 3.2 晴雨气象与 75% 霉腐临界湿度调控（`packages/game-core/src/core/park/environment.ts`）

1. **类型与状态（`types.ts`）**：
   - `export type WeatherKind = 'sunny' | 'cloudy' | 'rainy';`
   - `export type VentilationMode = 'ventilate' | 'seal';`
   - `ParkState` 新增：
     - `weather: WeatherKind`（Day 1 初始固定 `'sunny'`，保证首日测试零干扰）
     - `tomorrowWeather: WeatherKind`（由 `envRngState` 预抽：`0..44` `'sunny'`，`45..74` `'cloudy'`，`75..99` `'rainy'`）
     - `humidity: Record<ParkWarehouseId, number>`（整数百分比 `35..95`，Day 1 初始固定 `58`）
     - `ventilation: Record<ParkWarehouseId, VentilationMode>`（初始 `'seal'`）
   - `ParkAction` 新增：
     - `Command<'SET_VENTILATION', { mode: VentilationMode }>`（`morning` 或 `dispatch` 阶段可切换，免费 `0` 元）
     - `Command<'APPLY_DESICCANT', Record<string, never>>`（`morning` 或 `dispatch` 阶段投放生石灰吸潮包：费用 `12` 元，必须处于 `'seal'` 密封模式——若当前为 `'ventilate'` 开窗态直接投吸潮包，返回 `ERR_VENTILATION_OPEN` 提示“请先闭库密封再投放生石灰吸潮剂”！成功后立即将 `humidity[owner]` 降低 `18` 个百分点，下限截断至 `40`）。
2. **日结湿度演进与 `75%` 霉腐临界判定（`SETTLE_EVENING`）**：
   - 外部基准湿度：`OUTDOOR_HUMIDITY = { sunny: 48, cloudy: 66, rainy: 88 }`；
   - 若仓库已解锁 M9 `air_curtain`（库门风帘与光电自动恒湿）：日结自动等效执行最优门窗（晴天排湿、雨天闭封），`humidity` 稳定收敛至 `<= 62`；
   - 否则按当日 `ventilation[id]` 更新日终湿度：
     - `'ventilate'`（自然通风）：`nextH = Math.round(curH * 0.4 + outdoorH * 0.6)` —— 晴天（`48%`）可免费大幅降湿，但**雨天（`88%`）忘记关窗会导致潮气倒灌飙升**！
     - `'seal'`（闭库密封）：阻隔外湿，仅因库门作业微升：`nextH = Math.min(92, curH + (weather === 'rainy' ? 5 : 2))`。
   - **超过 `75%` 霉腐临界湿度惩罚**（B-1 冷藏库独立密封不受影响）：
     - 当结算后 `nextH > 75` 时，处于 `ambient` 或 `heavy` 架上的 `snack`（纸盒礼盒）当夜保质期额外 `-1` 天，`appliance`（小家电）每占用 1 格扣除 `10` 元防潮除锈费，并记 `humidityViolations += 1`。

---

## 四、M9 规格：储位动态优化与竖向扩建成长（第 3、5 章）

### 4.1 库内移库理货（`RELOCATE_SLOT`）与 EIQ/ABC 热力诊断

1. **移库动作（`ParkAction` 新增）**：
   - `Command<'RELOCATE_SLOT', { fromSlotId: SlotId; toSlotId: SlotId; quantity: number }>`（允许在 `morning` 或 `dispatch` 执行，不占发运叉车运力格）。
   - **严格校验**：
     - `fromSlotId === toSlotId` → `ERR_SAME_SLOT`；
     - 源或目标格不存在 → `ERR_SLOT_NOT_FOUND`；
     - 源格为空 → `ERR_INSUFFICIENT_STOCK`；
     - `quantity` 非正或大于源格余量 → `ERR_INVALID_QUANTITY`；
     - 重型货移往非 `heavy` 架 → `ERR_WEIGHT_EXCEEDS_RACK`；
     - 目标格非空时：**仅允许合并同 `skuId`、同 `remainingDays`、同 `unitCost` 的同质无次品批次**且合并后总数不超过目标格有效容量 `slotEffectiveCapacity`，否则返回 `ERR_SLOT_OCCUPIED` / `ERR_SLOT_CAPACITY_EXCEEDED`；目标格为空时校验 `quantity <= slotEffectiveCapacity`。
   - **移库通道步数与费用**：
     - 两格同巷道（`a.accessX === b.accessX`）：`steps = Math.abs(a.accessY - b.accessY)`（同排左右对调为 `0` 步，保底按 `2` 步计短驳）；
     - 两格跨巷道：取经前横干道 `y = 1` 或后横干道 `y = 5` 的最短通道曼哈顿距离：
       `steps = Math.abs(a.accessX - b.accessX) + Math.min((a.accessY - 1) + (b.accessY - 1), (5 - a.accessY) + (5 - b.accessY))`；
     - `fee = Math.max(2, steps) * SKUS[skuId].handlingCostPerStep`（现金不足返回 `ERR_INSUFFICIENT_CASH`）。
2. **只读 EIQ 与黄金储位诊断纯函数（`packages/game-core/src/core/park/slotting.ts`）**：
   - 导出 `analyzeEiqSlotting(state: GameState, windowDays = 7)`：
     - 扫描玩家仓库近 `windowDays` 天生成的客户订单（含老单与中标急单），统计每一种 SKU 的 **IK（出现订单行次数）**、**IQ（累计订购件数）**，以及全仓 **EQ（单均件数）**、**EN（单均品项数）**；
     - 按 `IK` 降序（平手按 `IQ` 降序）将 6 种 SKU 划分为：前 2 名 `'A'` 类高频爆款、中 2 名 `'B'` 类常规品、后 2 名 `'C'` 类慢流品；
     - 扫描当前 24 格，标记两类错配建议（`misplacedSlots`）：① `'C'` 类慢流货占据前排黄金位（`accessY === 2`）；② `'A'` 类高频货被塞在深处（`accessY === 4`）且对应合规区前排存在空位或 `'C'` 类货。

### 4.2 竖向堆垛扩容与设施技改（`UPGRADE_FACILITY`）

不改变地面 24 格像素布局，严格按课件第 3 章 p59「可堆层数三约束公式」向高度要空间：

1. **可升级项目枚举 `FacilityUpgradeId`**（每个仓库独立记录 `upgrades: Record<ParkWarehouseId, FacilityUpgradeId[]>`，初始为空数组 `[]`）：
   - `'aisle_tier_A2'`（造价 `600` 元）：加固加高 `A-2` 黄金常温巷道二层横梁；
   - `'aisle_tier_A1'`（造价 `550` 元）：加固加高 `A-1` 常温巷道二层横梁；
   - `'aisle_tier_C1'`（造价 `750` 元）：加固加高 `C-1` 重型托盘巷道二层横梁；
   - `'aisle_tier_B1'`（造价 `850` 元）：扩容 `B-1` 冷藏库双层货架；
   - `'dock_canopy'`（造价 `550` 元）：U 型月台越库雨棚（每日前 2 批越库免 `3` 元分拨费；月台过夜滞留费由 `10` 元降至 `5` 元；生鲜在月台过夜衰减由 `-3` 缓和至 `-2`）；
   - `'air_curtain'`（造价 `650` 元）：库门强风气幕帘与光电自动控湿（日结自动恒湿 `<= 62%` 防霉，且 `B-1` 冷藏库占用电费由 `8 元/格·天` 降至 `6 元/格·天`）。
2. **包装抗压与单格有效容量公式 `slotEffectiveCapacity(state: GameState, owner: WarehouseId, slotId: SlotId, skuId: SkuId): number`**：
   - 未升级对应巷道二层横梁（或经典单仓模式）时：恒等于 `SKUS[skuId].slotCapacity`；
   - 已升级对应巷道二层横梁时，按商品底层包装抗压等级（课件第 3 章 p59 $\lfloor W_{\text{crush}}/w \rfloor + 1$ 约束）计算：
     - **强抗压箱/桶/塑壳**（`drink`, `oil`, `appliance`）：倍率 `1.5`，即 `drink: 20 -> 30`，`oil: 10 -> 15`，`appliance: 6 -> 9`；
     - **弱抗压易损纸盒/鲜果奶**（`snack`, `milk`, `cherry`）：受包装抗压上限约束倍率 `1.25` 向下取整，即 `snack: 15 -> 18`，`milk: 15 -> 18`，`cherry: 12 -> 15`。
   - `previewPutaway`、`putaway`、`quickPutaway`、`RELOCATE_SLOT` 在园区模式下统一调用 `slotEffectiveCapacity` 进行容量校验。
3. **动作校验（`UPGRADE_FACILITY`）**：
   - 允许在 `morning`、`dispatch`、`evening` 执行（`bidding` 锁住返回 `ERR_WRONG_PHASE`）；
   - 非法设施 ID → `ERR_INVALID_FACILITY`；已购买同一升级 → `ERR_ALREADY_UPGRADED`；现金不足 → `ERR_INSUFFICIENT_CASH`。

---

## 五、前端实景与交互接入规范（`apps/web`）

保持星露谷暖橡木 + 羊皮纸视觉体系，确保 `1440×900` 与 `1280×720` 双视口零横向溢出、零遮挡：

1. **右上角状态盒与雨天氛围（`App.tsx`、`ParkScene.tsx`、`style.css`）**：
   - 状态盒紧凑展示今日天气图标与明日预报（`晴 48%` / `云 66%` / `雨 88%`）、库内实时湿度徽标（`> 75%` 变红闪烁预警），点击湿度徽标可快捷切换 `通风 / 密封` 或投放 `生石灰 (-18% · ¥12)`；
   - `weather === 'rainy'` 时在 `ParkScene` 叠加轻量 CSS 半透明斜雨线层（`pointer-events: none`，零 Canvas 性能负担）。
2. **月台货箱角标与质检交互（`App.tsx`、`ParkEntities.tsx`）**：
   - 底部手持货箱栏与月台托盘对 `tag !== 'clean' && !inspected` 的批次显示醒目角标（`颠簸压痕` / `雨途受潮`），选中该批次时底部快捷栏浮现 `抽检 ¥4` 与 `全检 ¥10` 按钮，检出索赔时弹出绿色飘字 `索赔成功 +¥X`。
3. **工单夹板三项升级（`stations/DispatchClipboard.tsx`、`scene/parkWorld.ts`）**：
   - **路线切换条**：当选中在架货位跨 `>= 2` 条巷道时，显示 `折返 Return` | `S型穿越` 胶囊按钮并调用 `compareRouting` 展示步数差；`parkWorld.ts` 的 `gridPointToWorld` 增加 `if (pt.y === REAR_CROSS_AISLE_Y) return { x: aisleX, y: 48 };`，使 `S-shape` 在地面渲染出穿过北端横廊的正交青色/黄色虚线；
   - **月台越库直拨区**：若 `wh.staging` 中存在当前订单所需 SKU，在工单夹板需求清单下方展示「⚡ 月台越库直发（0 步 · ¥3/批）」快捷勾选行，勾选后自动组装 `stagingPicks` 实时刷新 `previewOutbound` 净额。
4. **实景移库、双层叠箱与办公桌基建/EIQ 页签（`OfficeDeskModal.tsx`、`ParkEntities.tsx`）**：
   - 顶部工具栏或货架旁提供轻量「`EIQ 热力 / 移库`」开关：开启后 24 个货格显示 `A/B/C` 周转角标与黄金位错配高亮，先点源货格再点目标格即可触发 `RELOCATE_SLOT` 并由 `parkUi.ts` 派发库内叉车短驳动画；
   - 已解锁二层横梁的巷道在 `ParkEntities.tsx` 中为储位框渲染加固钢梁顶边，当批次数量超过基础 `slotCapacity` 时渲染双层叠箱图标；
   - `OfficeDeskModal.tsx` 新增「基建改造与 EIQ」页签，展示 `analyzeEiqSlotting` 统计表与 6 项 `UPGRADE_FACILITY` 图纸卡片。

---

## 六、分阶段实施顺序与自动化测试门禁

请严格按 **M7 → M8 → M9** 三个阶段分步推进；**每个阶段均按「① 更新 `docs/ARCHITECTURE.md` → ② 实现 `packages/game-core` 与单测 → ③ 实现 `apps/web` 与存档重放单测」的顺序提交规范原子 Commit**：

### 必须新增的单元测试覆盖（Vitest）

1. **M7 测试（`outbound.test.ts`、`park-quality.test.ts`、`parkStorageAdapter.test.ts`）**：
   - `S-shape` vs `Return` 手算验证：双巷深位（`A-1-05` + `B-1-05`：`22` 步 vs `26` 步，省 `4` 步）、双巷浅位（`A-1-01` + `B-1-01`：`22` 步 vs `18` 步，反亏 `4` 步）、三巷尾巷折返（`34` 步 vs `38` 步）、四巷全深位（`36` 步 vs `44` 步）、单巷退化相等；
   - 越库直发手算验证：纯月台越库 `0` 步 + `3` 元分拨费、月台+货架混合配货、重复 `batchId` 返回 `ERR_DUPLICATE_BATCH`；
   - 入库质检验证：`full` 100% 检出退赔（`refund + 25% bonus - 10`）、`sample` 检出与漏检、重复质检 `ERR_ALREADY_INSPECTED`、漏检次品发给客户扣 `2.5x` 退赔金、卖给 `reciprocal` 林叔扣 `trust -25`；
   - 验证既有 95 项 `game-core` 单测与 `createParkState(3)` 账本**零改动全通过**。
2. **M8 测试（`park-environment.test.ts`）**：
   - 相邻格判定矩阵（同巷道前后/左右相邻触发警告，跨巷道不触发）；`oil` 串味与生鲜错放结露传染的过夜扣减；
   - 晴天 `ventilate` 降湿、雨天 `ventilate` 倒灌破 `75%` 触发礼盒减寿与家电除潮费、开窗态投吸潮剂硬拒绝 `ERR_VENTILATION_OPEN`、密封态 `APPLY_DESICCANT` 立降 `18%`。
3. **M9 测试（`park-slotting-upgrade.test.ts`）**：
   - `RELOCATE_SLOT` 同巷道/跨巷道前后横廊最短步数手算、同质批次合并、超容/异品/重货错放硬拒绝；
   - `UPGRADE_FACILITY` 二层扩容后强抗压 `1.5x`（`drink` 30、`oil` 15）与弱抗压 `1.25x`（`cherry` 15）精确上限、`dock_canopy` 免前 2 批越库费、`air_curtain` 自动恒湿与冷库电费 `6 元/格`、重复升级 `ERR_ALREADY_UPGRADED`；
   - 包含 M7–M9 全部新动作的完整游戏序列经 `ParkStorageAdapter.exportJson -> importJson` 与 `replayParkActions` 100% 快照一致。

### 每阶段交付前自检命令清單

```bash
npm run format:check
npm run typecheck
npm test
npm run build
```

全部退出码必须为 `0`（若受限沙箱遇 esbuild `EPERM`，确保 `npm run typecheck` 为 `0` 并在汇报中明确说明，交由宿主机督工执行全量测试与浏览器实机验收）。
