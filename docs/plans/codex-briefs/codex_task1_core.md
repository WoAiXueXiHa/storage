你是 `Store/storage` 项目的核心内核工程师。请先完整阅读仓库根目录的 `AGENTS.md` 和 `docs/ARCHITECTURE.md`（重点是第 3 节与第 4 节 `v1.0 双仓像素园区扩展规格`），然后**仅修改 `packages/game-core/` 目录**，实现双仓像素园区内核与完整单元测试。

## 硬约束（督工将逐行审查 git diff，违规打回）

1. **严格遵守 `AGENTS.md` 反过度防御红线**：
   - 禁止静默 clamp 或假成功：非法阶段、叉车运力超载、暗标超封顶/非正总价/负数拆项、超每日 2 轮谈判上限、向无闲车邻居借车、买超过邻居余量的货、匀出非临期鲜货、现金不足外租/交易，**一律返回明确 `{ ok: false, error: { code, message } }` 且状态不变**。
   - 禁止多余防御样板：内部已由 TypeScript 保证的类型，禁止写冗余 `if (!state)`、多余 `try/catch`、无意义 `?? []` / `?? 0` fallback、提前造空壳抽象。
   - 严禁依赖 React/DOM/Node/Date/Math.random：所有随机性必须通过 `src/core/rng.ts` 纯函数推进，保证同 `seed` 100% 确定性可复现。
2. **向后兼容零回归**：
   - `createInitialState(seed)` 及既有 6 个动作的经典单仓行为**不得改变**，`src/__tests__/` 中已有 4 个测试文件**一行不改全部通过**。
   - `GameState` 顶层增加可选字段 `park?: ParkState`（`createInitialState` 中为 `undefined`；新增 `createParkState(seed, options?)` 初始化完整双仓 `warehouses: { player, 'rival-b' }` 与 `park`）。
   - `replayActions` 仍保持兼容；新增 `replayParkActions(seed, options, actions)` 便于双仓确定性重放验证。

## 具体实现范围（严格按 `docs/ARCHITECTURE.md` 第 4 节口径）

1. **`src/config/park.ts`**：
   - 经济常量：`initialCash: 2000`, `ownedForklifts: 2`, `slotsPerForklift: 2`, `forkliftWorkFee: 50`, `forkliftIdleFee: 30`, `publicRentalFee: 100`, `seasonDays: 14`, `evalCycleDays: 28`, `maxNegotiationRounds: 2`, `netWorthHealthyFactor: 0.85`, `netWorthExpiringFactor: 0.3`, `netWorthTransitFactor: 0.95`。
   - 3 种性格常量表（`rational` 老陈 / `reciprocal` 林叔 / `opportunistic` 周老板）。
2. **`src/core/types.ts`**：
   - 补齐园区类型：`DayPhase` (`'morning' | 'bidding' | 'dispatch' | 'evening'`)、`NeighborPersonality`、`RushOrder`（含 `playerBid: { goodsBid, serviceBid, totalBid } | null`）、`FleetDayState`、`NeighborState`、`NeighborMemoryEntry`、`NeighborHelpRequest`、`NeighborObservation`、`ParkDayLedger`、`PerformanceReport`、`ParkState`、`ParkOptions`。
   - 扩展 `GameAction` 新增动作：
     - `QUICK_PUTAWAY` (`{}`): 按匹配货区优先近月台顺序自动将 `staging` 批次上架（复用 `putaway` 同口径校验与步数搬运费，月台无货或无合规空位时明确报错或只上架可放部分——注意：如果月台为空返回 `ERR_STAGING_EMPTY`，如果装不进任何合规空位返回 `ERR_NO_SUITABLE_SLOT`；逐批完整执行，不静默丢货）。
     - `ENTER_BIDDING` (`{}`): `morning -> bidding`。
     - `SUBMIT_RUSH_BID` (`{ pass: true } | { pass: false; goodsBid: number; serviceBid: number }`): `morning` 或 `bidding` 阶段可提交；校验非负安全整数且 `1 <= goodsBid + serviceBid <= ceilingPrice`；同步算 B 仓密封报价并开标，中标方追加急单（营收精确等于 `totalBid`，急单 `id` 可识别为 rush），切换至 `dispatch`，并判定 B 仓是否挂 `activeRequest`。
     - `RENT_PUBLIC_FORKLIFT` (`{ count: number }`): `dispatch` 阶段，扣 `count * 100` 现金，增加 `publicRented`。
     - `NEGOTIATE_NEIGHBOR`: `dispatch` 阶段，3 种 `topic`：
       - `{ topic: 'borrow_forklift'; offerPrice: number }`
       - `{ topic: 'buy_stock'; skuId: SkuId; quantity: number; offerUnitPrice: number }`
       - `{ topic: 'sell_expiring'; slotId: SlotId; quantity: number; askUnitPrice: number }`
         每项每日最多 2 轮，第 1 轮未达心理价返回明确还价事件（不失败，记 1 轮并更新 `lastCounter`），第 2 轮未成或性格拒客则关闭该项谈判；成交则原子更新双方现金/车队/库存/暂存区与 `trust`/记忆。
     - `RESPOND_NEIGHBOR_REQUEST`: `dispatch` 阶段，回应 `neighbor.activeRequest`（`{ accept: false }` 或 `{ accept: true; askPrice: number; picks?: readonly Pick[] }` — 借车传 `askPrice`，卖货传 `askPrice` 与 `picks` 从 A 仓货位扣减并计拣选步数费；同样遵循 B 仓性格接受上限、最多 2 轮并更新跨日 `trust` 与记忆！）。
     - `SETTLE_EVENING` (`{}`): `dispatch` 阶段执行傍晚发车结账（闸门 2）：先由 B 仓自动执行当日履约与理货，再结算 A/B 双仓当日到期违约、叉车作业/闲置费（按 `ARCHITECTURE.md` 4.1 精确公式）、房租与货架运维、暂存滞留费、保质期衰减报废，追加双方 `DaySummary` 与 `ParkDayLedger`（含当日安全合规违规计数与期末净资产），切换至 `evening`（允许随后在 `evening` 下 `BUY_STANDARD` 订明天的货！）。
     - `SLEEP_NEXT_DAY` (`{}`): `evening` 阶段执行关门打烊：B 仓按行情与提前期自动补货，推进 `day += 1`，早班到货转入双方 `staging`，生成次日行情、周内波峰老单与新急单，重置当日 `fleets` 与 `todayTalks`，切换至 `morning`。
   - 阶段约束（仅当 `state.park` 存在时生效，经典单仓模式不受限）：
     - `PUTAWAY` / `QUICK_PUTAWAY`：允许在 `morning` 或 `dispatch` 执行；
     - `FULFILL_ORDER`：允许在 `dispatch` 执行，强制校验叉车可用运力格充足（不足返回 `ERR_INSUFFICIENT_CAPACITY`）并累加 `usedWorkloadSlots`；
     - `BUY_SPOT`：允许在 `dispatch` 执行；
     - `SELL_TO_MARKET`：允许在 `morning` 或 `dispatch` 执行，不占发运叉车格；
     - `BUY_STANDARD`：允许在 `evening`（或 `morning`/`dispatch`？按一日主路径规范，`evening` 是晚间订货主窗口；同时为了不破坏原有用户随时提前订货的扩展习惯，**请允许 `morning`、`dispatch`、`evening` 均可 `BUY_STANDARD`，仅 `bidding` 锁住避免开标穿帮，且晚间订货若在 `evening` 发生则同步扣减现金并记入晚间采购支出/下期备货**——清晰自然！）；
     - `END_DAY`：园区模式下请返回 `ERR_WRONG_PHASE` 提示使用 `SETTLE_EVENING` / `SLEEP_NEXT_DAY`，经典单仓模式下保持原行为 100% 不变。
3. **核心模块拆分**（扁平简洁，不搞过度设计）：
   - `src/core/park/workload.ts`
   - `src/core/park/generator.ts`（含周内波峰 `day % 7 === 6 || day % 7 === 0` 与急单生成）
   - `src/core/park/neighbor.ts`（含 `getNeighborObservation`、3 种性格暗标/谈判/求助/自动履约与补货）
   - `src/core/park/rules.ts`
   - `src/core/park/evaluation.ts`（含 `recommendFifoPicks`、`calculateNetWorth`、`evaluatePerformance`、`runBaselineAgent`）
   - 在 `src/index.ts` 完整导出所有新 API 与类型。
4. **配套 Vitest 单元测试**（在 `packages/game-core/src/__tests__/` 新增园区测试文件）：
   - 覆盖：
     1. 方案 B1 运力格折算、整车向上取整、手算叉车作业/闲置/外租/借车账目与防超载 `ERR_INSUFFICIENT_CAPACITY`；
     2. 一日四时段流转与两道硬闸门（含非法阶段错误码）、`QUICK_PUTAWAY` 与手动 `PUTAWAY` 同口径一致性；
     3. 急单拆项自算暗标（含非法出价拒收、价低者得、双方放弃流拍、`playerBid` 拆项保留）；
     4. 3 种 B 仓性格差异、矮围栏 `getNeighborObservation` 绝不泄露隐藏字段、重人情记仇型跨日被宰降 `trust` 次日涨价/拒借、每项每日 2 轮封顶、B 仓主动求助与玩家反开价；
     5. 周内波峰（第 6、7 天）、28 天双季五维评分（验证期末净资产抗清仓作弊）与 `runBaselineAgent` 同 Seed 确定性重放；
     6. `recommendFifoPicks` 推荐结果校验（确保按其拣货 0 次 FIFO 违规）。

## 完成前必须自验

运行以下全部命令并确保全部退出码为 0（且原 4 个测试文件未改动全绿）：

- `npm run typecheck --workspace=@storage/game-core`
- `npm test --workspace=@storage/game-core`
- `npm run build --workspace=@storage/game-core`
- `npm run format:check`（如格式有差异请运行 `npm run format`）

完成后汇报修改的文件清单、测试数量与任何需要注意的边界。
