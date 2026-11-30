你是 `Store/storage` 项目的前端与仿真工程专家。请先完整阅读 `AGENTS.md`、`docs/ARCHITECTURE.md` 以及 `apps/web/src/` 下相关文件，然后**仅修改 `apps/web/` 目录**（严禁改动 `packages/game-core/`、图片资源、`vitest.config.ts`、`vite.config.ts` 或 `package.json`！）。

> 注意：在受限沙箱里运行 `vitest` / `vite build` 可能会遇到 esbuild `spawn EPERM`——**严禁为了绕过沙箱去改 `vitest.config.ts`、`vite.config.ts` 或 `package.json`！** 请在沙箱内运行 `npm run typecheck --workspace=@storage/web` 验证 TypeScript 编译 0 错误；宿主督工会在你完成后立即在宿主机运行真实 `npm run format:check`、`npm run typecheck`、`npm test`、`npm run build` 并逐行审查 diff。

---

## 一、任务总目标与架构红线

本次任务彻底解决用户反馈的 2 个核心仿真问题 + 8 项客户端 Bug：

1. **严格装卸货时序**：货架/月台货物必须严格按 **「源点货物消失 → 叉车装货 → 沿合法通道运货 → 到达目标卸货 → 目标位置出现货物」** 的因果顺序演进（模仿 `openTCS` `TransportOrder → DriveOrder → Operation(LOAD/UNLOAD)` 与 `VDA 5050` `HARD` 阻塞装卸动作）。
2. **多台叉车零重叠、零幽灵分身、零死锁**：建立单一持久化车队实体池与双层防碰撞交通管制（模仿 `openTCS` 拓扑区块互斥锁 `Block/ZoneLock` + `Open-RMF / PIBT` 微观前瞻安全距与优先级仲裁）。
3. **不破坏 `packages/game-core` 确定性重放**：业务逻辑提交与 `ParkStorageAdapter` 快照重放校验保持 100% 不变；前端采用**表现层视觉库存投影（Visual Inventory Overlay）**协调真实业务状态与物理搬运动画。
4. **严守 `AGENTS.md` 反过度防御红线**：
   - 不静默 clamp/改写用户输入的非法数值，保留底层校验反馈；
   - 不写多余 `try/catch`、无意义 `if (!state)` 或空壳抽象；
   - 不在 `apps/web` 中私自计算业务金额、保质期、拣货步数或修改 `GameState`。

---

## 二、核心模块 1：新建 `apps/web/src/scene/fleetTraffic.ts`（纯 TS，零 React/DOM 依赖）

创建纯 TypeScript 仿真模块 `apps/web/src/scene/fleetTraffic.ts`，封装以下全部核心能力并导出清晰类型与函数：

### 2.1 拓扑坐标与专属停泊车位（精确对齐 `park-world-safe.png` 1420×768）

- **作业叉车尺寸**：统一为 `FORKLIFT_W = 72, FORKLIFT_H = 64`（适配 42~54px 窄巷道，不再双侧切进货架）。
- **专属停泊车位（互不重叠，彻底移除旧版把作业车堵在冷库门口 `y=244` 的错位设计）**：
  - `BAY_OWNED_0`: `{ x: 132, y: 536 }`（A 仓左下第 1 黄色停车框）
  - `BAY_OWNED_1`: `{ x: 298, y: 536 }`（A 仓左下第 2 黄色停车框）
  - `BAY_TEMP_0`: `{ x: 342, y: 438 }`（A 仓托盘西侧黄虚线叉车区，供第 1 台公共外租车或借入车停靠；完全避开托盘 `[432, 382, 592, 444]`、办公楼东墙 `x<=280` 与月台通道 `x>=394`）
  - `BAY_TEMP_1`: `{ x: 786, y: 468 }`（院子外租亭旁待命位；第 2 台及以上外租/借入车在此待命，有任务时经合规通道进场作业，不硬塞重叠）
  - `BAY_LENT_0`: `{ x: 1218, y: 356 }`、`BAY_LENT_1`: `{ x: 1338, y: 356 }`（B 仓两个黄色停车框，不再悬浮在 B 仓月台屋顶）
- **通道与交接节点（全部严格正交，零穿墙、零压托盘、零压冷库玻璃）**：
  - 停车位出场横道 `y = 456`（连接 `x = 132 / 298 / 342` 至汇入点 `(398, 456)`），经纵线 `x = 398` 上通月台外侧与主干道：
  - **月台装卸位（位于托盘西侧外缘，绝不驶上托盘！）**：
    - `DOCK_WORK = { x: 406, y: 406 }`（装卸时 `facingLeft = false`，叉头朝右对准托盘）
    - `DOCK_WAIT = { x: 398, y: 342 }`（月台外排队等候点）
  - **主干道横线 `y = 294`**（含错车礼让旁道 `y = 330`）：
    - `TRUNK_A1 = { x: 122, y: 294 }`
    - `TRUNK_A2 = { x: 295, y: 294 }`
    - `TRUNK_HUB = { x: 398, y: 294 }`
    - `TRUNK_COLD = { x: 420, y: 294 }` → 冷库门口交接位 `COLD_DOOR = { x: 420, y: 266 }`（停在冷帘门外，不再压上冷库玻璃格！）
    - `TRUNK_C1 = { x: 536, y: 294 }`
  - **24 格货位物理装卸点（方案 1：物理邻接巷道精确对准，不隔排取货）**：
    - `A-1-01..06`：`x = 122`, `y = [196, 130, 68]`, `zone = 'AISLE_A1'`, `facingLeft = true`（叉头向左对准 A-1）
    - `A-2-01 / 03 / 05`（左列）：`x = 122`, `y = [196, 130, 68]`, `zone = 'AISLE_A1'`, `facingLeft = false`（叉头向右对准 A-2 左列）
    - `A-2-02 / 04 / 06`（右列）：`x = 295`, `y = [196, 130, 68]`, `zone = 'AISLE_A2'`, `facingLeft = true`（叉头向左对准 A-2 右列）
    - `B-1-01..06`（冷库）：`x = 420`, `y = 266`, `zone = 'COLD_DOOR'`, `facingLeft = false`（冷库门前装卸）
    - `C-1-01..06`（重型架）：`x = 536`, `y = [196, 130, 68]`, `zone = 'AISLE_C1'`, `facingLeft = false`（叉头向右对准 C-1）
  - **跨仓合法道路（沿双仓绿色装卸坡道与底部沥青马路，零穿墙穿围栏！）**：
    - B 仓 → A 仓：`{ x: 1218, y: 356 } → { x: 1290, y: 356 } → { x: 1290, y: 650 } → { x: 510, y: 650 } → { x: 510, y: 456 } → { x: 398, y: 456 } → 目标点`
    - A 仓 → B 仓：反向沿 `{ x: 398, y: 456 } → { x: 510, y: 456 } → { x: 510, y: 650 } → { x: 1290, y: 650 } → { x: 1290, y: 356 } → B 仓车位/交接位`
    - 院子外租亭 → A 仓：`{ x: 786, y: 468 } → { x: 706, y: 468 } → { x: 706, y: 334 } → { x: 612, y: 334 } → { x: 612, y: 294 } → 主干道`（经东门洞，严格正交不穿墙！）

### 2.2 单一持久化车队实体池（`FleetVehicle`）

- 每台物理存在的叉车在 `FleetSimulation.vehicles` 中唯一驻留，包含：
  - `id: string`（如 `owned-0`, `owned-1`, `rental-0`, `borrowed-0`）
  - `kind: 'owned' | 'rental' | 'borrowed'`、`sprite: 'forklift' | 'forklift-rental' | 'forklift-neighbor'`
  - `homeBay: Point`、`lent: boolean`（若为借出给 B 仓的自备车则停靠 B 仓车位，不接 A 仓任务）
  - `pos: Point`、`facingLeft: boolean`
  - `status: 'IDLE' | 'TO_PICKUP' | 'LOADING' | 'TO_DROPOFF' | 'UNLOADING' | 'RETURNING' | 'WAITING_TRAFFIC'`
  - `actionProgress: number`（`0..1`，用于前端渲染货叉微升/微降与进度反馈）
  - `carry: { skuId: SkuId; quantity: number } | null`
  - `heldZones: ZoneId[]`、`currentOrderId: string | null`
- `syncFleetRoster(sim, fleet)`:
  - 严格保持在场物理车辆数与 `state.park.fleets.player`（`ownedCount`, `lentToNeighbor`, `publicRented`, `borrowedFromNeighbor`）1:1 守恒，绝不凭空产生分身！
  - 新增 `publicRented` 时生成 `rental-k` 并派发入场路径停入待命位；
  - 新增 `borrowedFromNeighbor` 时生成 `borrowed-k` 从 B 仓沿底部马路驰援进场，到达后**保留在车队池内参与后续任务**（彻底修复到达后人间蒸发的问题！）；
  - 新增 `lentToNeighbor` 时将一台闲置自备车标记 `lent = true` 并驶往 B 仓停车框。

### 2.3 严格装卸货状态机 + 视觉库存投影（Visual Inventory Overlay）

定义标准 `TransportOrder`（单调递增 `orderSeq` 生成唯一 ID，不再使用 `Date.now()`）：

- **`putaway`（上架）**：
  - 提交时立即在投影层登记：
    - `stagingPickupReserve`: 保留刚从 `wh.staging` 扣掉的批次数量（月台货箱先不消失！）
    - `slotInboundHold`: 暂隐刚写入 `wh.slots[slotId]` 的上架数量（目标货架先不出现货箱，显示预约虚线占位框！）
  - 执行顺序：空车从当前位驶往 `DOCK_WORK` → `LOADING`（停顿 `0.42s`，叉头朝右对准托盘，进度跨 `0.45` 时原子扣减 `stagingPickupReserve` **月台货箱消失** 且 `vehicle.carry` 装上货箱）→ 载货驶往目标货位（申请巷道锁）→ `UNLOADING`（停顿 `0.42s`，叉头朝向目标货架，进度跨 `0.55` 时原子清空 `vehicle.carry` **叉车卸货** 且扣减 `slotInboundHold` **目标货架出现货箱 + 触发 `added` 特效与 `+N 商品名!` 飘字**）→ 释放巷道锁 → 若队列中有下一单上架且无冲突可直接衔接去月台，否则空车返位 `RETURNING → IDLE`。
  - **`QUICK_PUTAWAY`**：将返回的**全部** `PUTAWAY_COMPLETED` 事件（不截断前 4 格！）逐格拆成独立 `putaway` `TransportOrder` 入队，由车队池中所有空闲叉车并发领取、有序装卸，互不重叠。
- **`outbound`（按单出库 / 自由市场 / 匀临期鲜货 / 回应 B 仓买货）**：
  - 提交时立即在投影层登记：`slotOutboundGhost`（增量累加每格被拣数量与 SKU 快照，**货架货箱先留在架上不消失**！）。
  - 同货位因果依赖：若某被拣货位此时存在未完成的 `putaway` 订单，自动记录 `dependsOnOrderIds`，保证必须等前置上架车卸完货退出巷道后，出库车才进入该货位取货！
  - 执行顺序（支持多格拣货）：空车按物理巷道顺序（`AISLE_A1 → AISLE_A2 → COLD_DOOR → AISLE_C1`）依次前往每个被拣货位 → 每抵达一格先 `LOADING`（停顿 `0.42s`，叉头朝向该货架，进度跨 `0.45` 时原子扣减 `slotOutboundGhost` **该格货架货物消失/减少 + 触发 `removed` 特效与 `-N 已铲出` 飘字**，并累计到 `vehicle.carry`）→ 离开巷道释放锁 → 全部拣齐后载货驶往卸货点（客户/市场单去 `DOCK_WORK`；匀鲜货/卖给 B 仓经底部马路去 B 仓交接位）→ `UNLOADING`（停顿 `0.42s`，进度跨 `0.55` 时清空 `vehicle.carry` 并弹出装车营收/交接飘字）→ 空车返位 `RETURNING → IDLE`。
- **`neighbor_buy`（向 B 仓买余货）**：
  - 提交时在投影层登记 `stagingInboundHold`（A 仓月台先暂隐新买货箱），派一台临时访客车（或 B 仓送货车）从 B 仓装货沿底部马路开至 A 仓 `DOCK_WORK` → `UNLOADING` 跨 `0.55` 时卸货解除 `stagingInboundHold` → A 仓月台出现该货箱 + 飘字 → 访客车沿底部马路返 B 仓退场。
- **投影查询与事件消费**：
  - `getProjectedSlot(slotId, logicalSlot, sim)`: 返回 `{ displayBatch, inboundPending, inboundSkuId }`
  - `getProjectedStaging(logicalStaging, sim)`: 返回供月台与热键栏安全展示的投影批次列表（注意：**热键栏仍使用逻辑 `wh.staging` 保证玩家不能重复选中已提交上架的批次；月台实景像素托盘堆垛使用 `getProjectedStaging` 呈现“叉车来取才消失”的物理真实感！**）
  - `consumeVisualEvents(sim)`: 返回本帧触发的 `{ slotFx: { slotId, kind: 'added' | 'removed' }[], popups: WorldPopup[] }`。
  - `flushFleetSimulation(sim)`: 瞬间清零所有视觉在途投影、将全部活跃订单标记完成、释放全部锁并让所有在场车辆回到专属停泊位（用于 `SETTLE_EVENING`、`SLEEP_NEXT_DAY`、读档/新局）。

### 2.4 双层防碰撞与防死锁交通管制

1. **第一层：拓扑互斥区块锁（`ZoneLockTable`，仿 `openTCS`）**
   - 互斥资源块：`AISLE_A1`、`AISLE_A2`、`COLD_DOOR`、`AISLE_C1`、`DOCK_LOAD_ZONE`、`BAY_EXIT_LANE`。
   - 车辆即将进入任一互斥块前必须 `tryAcquire(vehicle.id, zone)`：
     - 成功：进入并持有直到完全离开该块（回到主干道或停车位）后立即 `release`；
     - 失败：在块外安全让行点停稳并进入 `WAITING_TRAFFIC` 状态等待，绝不越线。
   - **无环铁律**：任何时刻单车最多持有 1 个末端工作块（`AISLE_* / COLD_DOOR / DOCK_LOAD_ZONE`），离开当前工作块回到主干道并释放旧锁后，才允许请求下一个工作块。
2. **第二层：微观前瞻包络安全距 + 优先级仲裁（仿 `Open-RMF / PIBT`）**
   - `MIN_VEHICLE_SEP = 76`（大于车宽 `72px`），恢复迟滞 `RESUME_VEHICLE_SEP = 84`。
   - 每帧 `stepFleetSimulation(sim, dt, playerPos?)` 按固定优先级顺序推进车辆（优先级：**正退出窄巷道/工作区 > 载货中 > 订单号更小 > 车辆 ID 字典序**）：
     - 预测本帧候选位置 `candPos`；若存在其他在场车辆（不含已借出远在 B 仓的车辆）满足 `dist(candPos, other.pos) < MIN_VEHICLE_SEP` 且 `dist(candPos, other.pos) < dist(curPos, other.pos)`（正在逼近），则当前低优先级车停在原地等待（`WAITING_TRAFFIC`）。
     - **防相向僵持（2-Cycle Anti-Deadlock）**：若两车在主干道 `y = 294` 上因相向而行连续等待超过 `0.35s`，低优先级车自动插入临时错车让行点（下移至旁道 `y = 330` 错开后恢复原路线），保证**多车高并发下 100% 零重叠、零死锁**！
   - **礼让行人（玩家调度员）**：行驶中车辆前方 `56px` 扇区内检测到 `playerPos` 时减速停等（累计等待超过 `2.0s` 改为缓速绕过以免玩家刻意堵路导致任务卡死）。
   - **动态人物碰撞框导出 `getFleetPlayerObstacles(sim): Rect[]`**：仅对当前停在 A 仓内静止/装卸等待的车辆导出真实脚底碰撞盒（停在左下黄色停车框的车本身就在可行走区外，绝不在早间空荡荡的主干道生成空气墙！）。

---

## 三、核心模块 2：接入渲染与修复其余 8 项客户端 Bug

请逐项完成以下文件改造：

1. **`apps/web/src/scene/parkWorld.ts`**
   - 更新 `SLOT_WORLD_MAP`：按方案 1 修正 `A-2-01/03/05` 的 `aisleX = 122`，`A-2-02/04/06` 的 `aisleX = 295`，`B-1-01..06` 的 `aisleX = 420, aisleY = 266`；
   - 保留 `routeToWorldPoints(path)` 严格正交输出（兼容 `parkWorld.test.ts`）；新增 `buildSlotPreviewRoute(slotIds)` 或保持地面预览虚线与物理邻接巷道视觉一致；
   - 修复 `getDynamicVehicleObstacles(state)`：不再在早间（`workingOwned === 0` 且无车停在主干道）返回假障碍框 `[356, 276, 424, 308]`（消灭隐形空气墙），并优先由 `ParkScene` 传入 `fleetObstacles`。

2. **`apps/web/src/scene/ParkEntities.tsx`**
   - 删除旧的 `AnimatedForklift`、静态自备/外租叉车双轨渲染和提前触发特效的 `useEffect([wh.slots])`；
   - 统一渲染 `fleetVehicles`（`72×64`，根据 `status === 'LOADING' | 'UNLOADING'` 与 `actionProgress` 做货叉上下微动动画，载货时渲染 `sku-*.png` 与件数角标，`WAITING_TRAFFIC` 时显示温和琥珀色「让行」小标识）；
   - 公共外租亭外在未租车时保留 1 台静态展示样车（不与租入的活跃车重叠）；
   - 24 格货架渲染接入 `projectedSlots`：若 `inboundPending && !displayBatch`，渲染淡黄虚线「运入中」预约框（`.slot-inbound-reserved`）；
   - 月台实景货箱渲染接入 `projectedStaging`，将 `.staging-world-crate` 改为可点击 `<button>`，支持点击直接抱起对应批次（若该批次仍在逻辑 `wh.staging` 中）；
   - `slotFx` 使用每格递增版本号 `fxSeq` 清除，杜绝快速连续操作时的定时器误删竞态；特效与世界飘字改为由 `fleetTraffic` 原子装卸事件精确触发。

3. **`apps/web/src/scene/ParkScene.tsx`**
   - `movementLocked` 加入 `'neighbor'` 与 `'dispatch'`（或 `'dispatch'` 时禁用 WASD 移动与点击空白地面自动寻路，仅保留点击实景货架货箱与夹板交互，防止角色跑到锁定镜头外）；
   - 点击寻路沿 `route.current` 移动时也经由 `moveWithSliding(..., latestRef.current.obstacles)` 检测碰撞，受阻则停止或重算，不再穿模走过动态车辆；
   - `onWheel` 滚轮缩放使用 `currentFrameRef.current` 保持当前步行帧，消除缩放时的帧闪跳；
   - 把玩家实时坐标 `positionRef` 或回调提供给车队礼让行人检测，并使用 `fleetObstacles` 做实时碰撞。

4. **`apps/web/src/App.tsx` & `apps/web/src/parkUi.ts`**
   - 用单一 `requestAnimationFrame` 循环驱动 `FleetSimulation`（通过 `useRef` 维护仿真内核，按帧刷新轻量渲染快照给 `ParkScene`/`ParkEntities`，避免每帧重跑重逻辑）；
   - 全量接入 `PUTAWAY`、`QUICK_PUTAWAY`、`FULFILL_ORDER`、`SELL_TO_MARKET`、`NEGOTIATE_NEIGHBOR`（`borrow_forklift` / `buy_stock` / `sell_expiring`）、`RESPOND_NEIGHBOR_REQUEST`（借出叉车 / 供货）、`RENT_PUBLIC_FORKLIFT` 的车队实体同步与 `TransportOrder` 派发；
   - 在 `SETTLE_EVENING`、`SLEEP_NEXT_DAY` 与切换存档时调用 `flushFleetSimulation`；
   - 修复 `openStation('shelf')`：只要 `wh.staging.length > 0`（含白天买现货/买余货），优先抱起首批暂存货箱方便上架；月台空且在 `dispatch` 阶段再开出库夹板；
   - 优化 `act()` 失败提示：toast 展示友好中文 `result.error.message`（不再在玩家界面拼接生硬的 `ERR_XXX · ` 英文前缀，保留 `console.debug(result.error.code, result.error.message)`）；
   - 修正操作说明弹窗第 3 条文案为「打开『按单出库拣货』停靠右侧工单夹板，直接点左侧像素货架货箱加入路线」（与实际样式对齐）。

5. **`apps/web/src/stations/DispatchClipboard.tsx`、`BulletinModal.tsx`、`NeighborModal.tsx`、`ui.tsx`、`style.css`**
   - `DispatchClipboard.tsx`：`mode === 'order'` 时，`dispatch-go-btn` 在 `!(preview?.ok && preview.complete)` 时禁用，并在按钮文字清晰提示未配齐状态（如「配齐订单后即可发运」）；
   - `ui.tsx`：`Quantity` 增加可选 `max?: number` 属性（仅传给 `<input max={max} />` 方便滚轮/微调，严禁在 `onChange` 中静默 clamp 非法手动输入，遵守 `AGENTS.md` 红线）；
   - `BulletinModal.tsx`：当 `goods === '' || service === '' || (bidPreview !== null && !bidPreview.ok)` 时禁用「★ 盖章投出密封暗标」按钮，避免误点报错；
   - `NeighborModal.tsx`：当 `Number.isNaN(price)` 或（`respond_request` 买货时 `picks.length === 0`）禁用「递出报价」按钮；
   - `style.css`：新增 `.slot-inbound-reserved`、`.forklift-wait-badge`、`.active-forklift.loading` / `.unloading` 货叉微动效、`.active-forklift-qty` 多件角标，取消 `.staging-world-crate` 的 `pointer-events: none` 并增加点击悬停态。

---

## 四、必须配套的单元测试

1. **新增 `apps/web/src/scene/__tests__/fleetTraffic.test.ts`**，全面验证：
   - **上架严格时序**：提交上架后 `t=0` 时月台投影保留货箱、目标货架投影为空且 `inboundPending=true`；推进仿真直到 `LOADING` 越过 45% 瞬间月台消失且车上载货；运输途中月台与货架均无该货箱；抵达货架 `UNLOADING` 越过 55% 瞬间车空且目标货架出现货箱并产出 `added` 特效事件；
   - **出库严格时序**：提交出库（含多格跨通道拣货）后 `t=0` 时货架投影保留原货箱；推进仿真验证每到一格 `LOADING` 瞬间对应货架消失/减少且产 `removed` 特效，最后到月台 `UNLOADING` 瞬间车空并产营收飘字；
   - **因果依赖与连拆出库**：① 同一货格连下两笔部分出库单，投影依次递减；② 刚提交上架（叉车尚未卸货）立刻提交该格出库，出库车等待前置上架卸完货退出巷道后再进入铲货；
   - **多车零重叠 & 零死锁压测**：
     - 2 台自备车并发执行 6 格 `QUICK_PUTAWAY`；
     - 2 台自备车 + 1 台公共外租车 + 1 台 B 仓借入车（共 4 台）并发抢占同一窄巷道（如 `AISLE_A1`）及多通道混合上下架；
     - 逐帧步进（`dt = 0.02s`）直到全部任务完成并返位，**每一帧断言所有在场非借出车辆两两中心距严格 `>= 72px`（绝无重叠），且在合理步数内 100% 完工（绝无死锁）**；
   - **车队守恒与借入车常驻**：验证早间理货绝不产生第 3 台幽灵车；借入 B 仓车沿合法坡道/马路进场后常驻车队池并能接单作业；`flushFleetSimulation` 一键清零在途投影。
2. **同步更新 `apps/web/src/scene/__tests__/parkWorld.test.ts`**：
   - 验证更新后的 `SLOT_WORLD_MAP` 与 24 格互不重叠；
   - 验证早间无作业车挡在主干道时不产生空气墙，而传入动态车队停靠障碍盒时正确触发碰撞阻挡与滑动推正。

---

## 五、完成前自检（在沙箱内执行）

完成全部编码后，请在 `Store/storage` 目录执行：

1. `npm run typecheck --workspace=@storage/web`（确保 0 类型错误）；
2. `git status` 检查仅改动了 `apps/web/` 目录下的文件；
3. 汇报改动的全部文件清单、核心设计要点以及任何需要注意的边界情况。
