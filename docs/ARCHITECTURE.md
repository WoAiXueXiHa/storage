# 仓储经营与多智能体博弈系统 — 架构与领域规格（v0.1 基线）

> 本文档是 `E:\学校\毕设\Store\storage` 仓库的单一事实来源。所有规则公式、货位拓扑、数据结构与同步协议以此为准。

---

### 本轮领域规格补充

- [经营统计](STATISTICS.md)：IK 按订单与品项去重；按趟统计 FEFO/FIFO 合规并区分历史样本；净资产变化用有方向的差额解释。
- [发运与结账反馈](DISPATCH.md)：预览共享正式结算的逐单计算，仅今天到期未发订单产生违约金。
- [课程实验台](COURSE-LAB.md)：晚间补货点与订货量分开；堆垛与运力配置是独立教学模型。查看实验不改变经营状态、随机数或日志。
- 园区早间与白天标准采购按今日进价，晚间按次晨实际进价，暗标期暂停。晚间界面报价、两仓预算、扣款和入库成本共用同一只读报价。Seed 3 首日晚间现金 1,730 元，以次晨单价 10 元订饮料 3 件，余额为 1,700 元。旧档在已保存命令分界内沿用原今日价，历史回放和同 Seed 对照按同一营业日的规则解释。
- 波次按原合同分别列入老单、急单明细，整趟作业费用只记一次。同源园区存档同时限一个标签页写入，其他页面可查看，接管经营前须取得写入权并读取最新存档。

## 1. 产品定位与核心命题

本项目面向《智能仓储管理》课程研究与可持续个人经营玩法，融合**星露谷式的跨天经营节奏**与**仓储运筹决策深度**，核心解决以下仓储管理问题：

1. **货架区域与存放决策（第 3、6 章）**：三类不同物理与成本特性的货架、二维通道与月台距离、商品属性匹配与批次保质期（FIFO）。
2. **补货提前期与双通道经营（第 4、5 章）**：按商品属性区分 1~7 天到货提前期，结合**客户订单驱动**与**自由市场买卖**双通道做资金、货位与行情博弈。
3. **不同订单对应不同拣选策略（第 4、5 章，v0.2 深化）**：从 v0.1 手动点选货位拣货平滑演进到按单摘果、批量播种与越库直发对比。
4. **多智能体博弈与人机对照（v0.4 扩展）**：同一套纯 TypeScript 仿真内核支持真人操作与 AI 智能体同岗位替换、多仓互动谈判及可复现实验日志导出。

---

## 2. 技术选型与长期演进架构（方案 A + MongoDB/Redis）

### 2.1 技术栈

- **工程组织**：全栈 TypeScript Monorepo（`npm workspaces`）
  - `packages/game-core`：纯 TypeScript 仿真引擎、共享协议类型与单元测试（**零 React/DOM/Node 依赖，前后端同构**）。
  - `apps/web`：React + TypeScript + Vite 前端（v0.1~v0.2 采用高精度平面仓库网格与路径渲染；v0.3+ 可在表现层无痛接入 Canvas/PixiJS 像素画面）。
  - `apps/server`（v0.3 启用）：Node.js + Fastify + TypeScript 无状态后端，直接复用 `packages/game-core` 做权威重放校验；若未来扩至多人实时同园，可在 TS 生态直接接入 Colyseus。
- **存储与缓存路线**：
  - **v0.1~v0.2 本地运行阶段**：通过 `StorageAdapter` 接口落地浏览器 `IndexedDB` / `localStorage` 自动存档 + JSON 导入导出。
  - **v0.3+ 自有服务器上线阶段**：**MongoDB（主存储，存仓库快照文档与完整 Action 流水）+ Redis（热点存档缓存、分布式锁、限流、排行榜与异步任务队列）**，配合 Nginx/Caddy 反向代理与 Docker Compose 编排。

### 2.2 面向高并发与稳定性的前后端同步协议

从 v0.1 起，前端与内核之间严格使用标准 **命令流（Action-Batch）协议**：

- 所有业务变更表达为不可变 `GameAction`（带 `actionId`、`type`、`payload`）；
- 核心入口：`dispatchAction(state, action) => ActionResult`，返回 `{ ok: true, nextState, events }` 或 `{ ok: false, error: { code, message } }`；
- 前端通过 `packages/game-core` 本地执行乐观更新（0 延迟交互），并按递增序号 `seq` 累积 `ActionLogEntry[]`；
- 未来接入 `apps/server` 时，客户端按批次提交 `{ saveId, baseVersion, actions }`，服务端做**幂等去重 + 乐观锁版本校验 + `game-core` 同构重放**，兼顾低流量、防作弊、弱网断线续传与全量回放实验分析。

### 2.3 多仓预留结构

`GameState` 顶层使用 `warehouses: Record<WarehouseId, WarehouseState>`（v0.1 仅初始化 `player` 一座仓库），`activeWarehouseId: 'player'`。未来接入隔壁 AI 邻居 `rival-b` 及公共院子公告板时，无需重构已有仓库代码。

---

## 3. v0.1 领域模型与精确规则口径

### 3.1 仓库平面布局与三类货架（共 24 格）

仓库采用标准平行通道网格（`x: 0..11`, `y: 0..5`）：

- **月台原点（Dock）**：`(x: 4, y: 0)`，收发货月台及暂存区（`staging`）位于此处。
- **横向干道**：前横干道 `y = 1`（连接 Dock 与全部纵向通道），后横干道 `y = 5`（S 型穿越拣选使用）。
- **4 条纵向通道**，每条通道左右两侧各 3 格纵深（`y = 2` 近月台黄金位、`y = 3` 中段、`y = 4` 深处）：

| 区域       | 货架类型 (`rackType`)   | 通道 `accessX` | 货位列 `x` | 格位编码（6 格/通道） | 格数 | 日运维费（仅占用格扣费） |
| :--------- | :---------------------- | :------------: | :--------: | :-------------------- | :--: | :----------------------: |
| **A 区左** | `ambient`（常温轻型架） |      `1`       |  `0`, `2`  | `A-1-01`..`A-1-06`    |  6   |        0 元/格·天        |
| **A 区右** | `ambient`（常温轻型架） |      `4`       |  `3`, `5`  | `A-2-01`..`A-2-06`    |  6   |        0 元/格·天        |
| **B 区**   | `chilled`（冷藏保鲜架） |      `7`       |  `6`, `8`  | `B-1-01`..`B-1-06`    |  6   |  8 元/格·天（冷库电费）  |
| **C 区**   | `heavy`（重型托盘架）   |      `10`      | `9`, `11`  | `C-1-01`..`C-1-06`    |  6   |   4 元/格·天（维护费）   |

每个货位顺序编码规则（同通道内按由近及远、先左后右）：

- `01`: `(leftX, y=2)`，`02`: `(rightX, y=2)`（前排黄金位）
- `03`: `(leftX, y=3)`，`04`: `(rightX, y=3)`（中排）
- `05`: `(leftX, y=4)`，`06`: `(rightX, y=4)`（后排深处位）

### 3.2 行走步数与搬运/拣选成本公式

- **单格单程步数**（Dock `(4,0)` → 前横通道 `y=1` → 目标通道 `accessX` → 站立点 `(accessX, accessY)`）：
  `singleWaySteps(slot) = |slot.accessX - 4| + slot.accessY`
  - 示例：`A-2-01` (`accessX=4, y=2`) 单程 2 步（往返 4 步）；`B-1-01` (`7, 2`) 单程 5 步（往返 10 步）；`C-1-06` (`10, 4`) 单程 10 步（往返 20 步）。
- **多格一趟拣选步数（前横通道折返 Return Routing）**：
  给定非空目标货位集合 `slots`：
  - 按通道 `accessX` 分组，计算每条涉及通道的最深坐标 `maxY(aisle)`；
  - 横向覆盖范围：`minX = min(dock.x, ...aisles)`，`maxX = max(dock.x, ...aisles)`；
  - `tripSteps(slots) = 2 + 2 * (maxX - minX) + sum_{aisle}(2 * (maxY(aisle) - 1))`。
  - 性质验证：
    - 单格 `(4, 2)`：`2 + 0 + 2*(2-1) = 4` 步；
    - 同通道 `(4, 2)` 与 `(4, 4)`：`2 + 0 + 2*(4-1) = 8` 步（同通道顺路拣货明显省步数）；
    - 跨通道 `(1, 2)` 与 `(7, 3)`：`2 + 2*(7-1) + 2*(2-1) + 2*(3-1) = 20` 步。
- **S 型穿越**（`routing: 's-shape'`）：将命中巷道按 `accessX` 升序排列，令巷道数为 `k`。从前横干道进入首巷，在前后横干道间交替整巷穿越，沿当前横干道前往下一巷。奇数条巷道时末巷仅至其最深货位折返，单巷与 Return 相同。回到前横干道后返回月台。
  - 步数为 `2 + 2 * (maxX - minX) + 8 * floor(k / 2) + (k % 2) * 2 * (maxY(last) - 1)`。两条深巷 A-1、B-1 穿越需 22 步、折返需 26 步；取两巷浅位时分别为 22、18 步。省步数取 Return 减 S 型，打平推荐 Return。省略路线时默认 Return。
- **搬运单步费率**：
  - `ambient` / `chilled` 商品：`1` 元/步；
  - `heavy` 商品：`2` 元/步；
  - 上架成本 = `singleWaySteps(slot) * 2 * sku.handlingCostPerStep`；
  - 出库的货架搬运费 = 所选路线步数 × 在架所选 SKU 的最高单步费率。波次分拣费与月台越库分拨费按第 3.5 节另计。
- 上架预览的 `path` 与出库预览的 `tripPath` 均返回从 Dock 出发、沿通道作业后回到 Dock 的折线点序列。相邻点的曼哈顿距离之和等于预览步数。
- 按单配货的草稿预览允许少拣，用已选数量和订单单价估算当前清单的营收，预计净额扣除本趟拣选费。只有逐项配齐后才能提交并结算整单。

### 3.3 六种基础 SKU 配置

| `skuId`     | 名称         | 商品属性 (`storageClass`) | 单格容量 | 提前期 (`leadTimeDays`) | 基准进价 | 应急现货价 | 基准订单价 | 基准市场收购价 |  适宜保质期(天)  | 单步搬运费 |
| :---------- | :----------- | :------------------------ | :------: | :---------------------: | :------: | :--------: | :--------: | :------------: | :--------------: | :--------: |
| `drink`     | 瓶装饮料     | `ambient`                 |    20    |            1            |    10    |     14     |     18     |       12       |        30        |     1      |
| `snack`     | 精品零食礼盒 | `ambient`                 |    15    |            2            |    25    |     34     |     40     |       28       |        14        |     1      |
| `milk`      | 巴氏鲜奶     | `chilled`                 |    15    |            1            |    18    |     25     |     32     |       20       |        3         |     1      |
| `cherry`    | 进口车厘子   | `chilled`                 |    12    |            3            |    50    |     68     |     84     |       54       |        4         |     1      |
| `oil`       | 整托粮油基材 | `heavy`                   |    10    |            3            |    60    |     81     |     95     |       66       |        30        |     2      |
| `appliance` | 家用小家电   | `heavy`                   |    6     |            7            |   140    |    189     |    230     |      155       | `null`（不过期） |     2      |

### 3.4 货架存放约束（单格单批次原则）

1. **单格单批次**：每个货位同一时间最多存放 1 个批次（`batch`）。向已有同批次/不同批次的非空货位上架时，**若非空即返回 `ERR_SLOT_OCCUPIED`**（v0.1 保持一格一批极度清晰；暂存区一批货支持按数量拆分上架到多个空位）。
   整批上架保留原 `batchId`。部分上架时，在架部分获得唯一的新 `batchId`，暂存余量保留原 ID。
2. **容量校验**：上架数量必须为正整数，且不超过暂存区该批次剩余数量与目标 SKU 的单格容量 `slotCapacity`，否则返回 `ERR_INVALID_QUANTITY` / `ERR_SLOT_CAPACITY_EXCEEDED`。
3. **重型货硬约束**：`storageClass === 'heavy'` 的商品**只能放入 `heavy`（C 区）货架**；尝试放入 `ambient` 或 `chilled` 架时硬拒绝，返回 `ERR_WEIGHT_EXCEEDS_RACK`。
4. **生鲜错放惩罚**：`storageClass === 'chilled'` 的商品允许应急放入 `ambient` 或 `heavy` 架，但日结时保质期**额外加速衰减**（每天减 `3` 天而非 `1` 天），上架结果事件附带明确警告 `WARN_CHILLED_MISPLACED`。
5. **常温放冷藏/重型**：允许放入，但会按所放货架照常扣除每日冷库电费（`8` 元）或重型维护费（`4` 元），上架结果事件附带提示 `WARN_RACK_COST_SUBOPTIMAL`。

### 3.5 采购、在途与双通道出库

1. **标准采购（`BUY_STANDARD`）**：按当日市场采购价付款，生成在途采购单 `PurchaseOrder`（`arrivalDay = state.day + sku.leadTimeDays`）；到货当天早上自动转入月台暂存区 `staging`。
2. **应急现货采购（`BUY_SPOT`）**：按当日应急现货价（约当日采购价 × `1.35` 向上取整）付款，**立即进入月台暂存区 `staging`**，用于紧急补缺防卡死。
3. **出库通道 A — 按单摘果（`FULFILL_ORDER`）与波次合单播种（`FULFILL_BATCH_ORDERS`）**：
   - 按单指定一张开放订单。波次指定 2～3 张互不重复的开放订单，可混选老单和中标急单。数量越界或单号重复返回 `ERR_INVALID_BATCH`，再按单号顺序检查订单是否存在、是否开放。
   - 玩家手动指定 `picks: Array<{ slotId, quantity }>`，按 SKU 合并需求后必须精确配齐，在架库存须充足。草稿可少拣，营收按所选订单及其品项行顺序逐行分摊。配齐后发放全部所选订单货款，一次扣货并完成这些订单。
   - 波次分拣费 `sortingFee = 6 * (orderIds.length - 1)`，纯货架作业的总拣选费为 `fee = tripSteps * maxRate + sortingFee`。按单与自由市场的分拣费为 0，严格预览可读取该字段，并保留原有的可枚举字段。近门小单节省的步数可能抵不过分拣费，重轻混拣则全程按最高费率收费。
   - **月台越库直发**：按单与波次均可附带 `stagingPicks: Array<{ batchId, quantity }>`，与在架清单合并核对需求。每个来源限选一次，件数为正整数且不超过余量，扣完移除、部分发运保留原批号。出库统一按以下优先级校验：订单集合与状态（`ERR_INVALID_BATCH` / `ERR_ORDER_NOT_FOUND` / `ERR_ORDER_NOT_OPEN`）→ 清单非空（`ERR_EMPTY_PICKS`）→ 在架清单（`ERR_DUPLICATE_SLOT` / `ERR_INVALID_QUANTITY` / `ERR_SLOT_NOT_FOUND` / `ERR_INSUFFICIENT_STOCK`）→ 月台越库清单（`ERR_DUPLICATE_BATCH` / `ERR_INVALID_QUANTITY` / `ERR_BATCH_NOT_FOUND` / `ERR_INSUFFICIENT_STOCK`）→ 订单品项需求核对（`ERR_ORDER_MISMATCH`）→ 拣货路线策略（`ERR_INVALID_ROUTING`）。自由市场仅接受在架清单和可选路线。
   - 越库分拨费为 `stagingPicks.length * ECONOMY.crossDockFeePerBatch`，每批 3 元。总费用为货架路线步数 × 在架商品最高步费 + 播种分拣费 + 越库分拨费。纯越库路径只有月台原点，步数和搬运费均为零，订单照常占运力格。月台所选批次同样与出库后在架余货比较优先级。自由市场仅接受在架清单和可选路线。
   - **FIFO 审计**：同一 SKU 优先取剩余保质期最短的批次（FEFO）。剩余保质期相等或均为 `null` 时，优先取入库日更早的批次（FIFO）。若拣货后仍有优先级更高的在架余货，则为该 SKU 记录一次 `FIFO_VIOLATION` 事件计入当日统计，出库照常结算。
4. **出库通道 B — 市场自由出售（`SELL_TO_MARKET`）**：
   - 玩家手动挑选任意 1 个或多个货位批次 `picks: Array<{ slotId, quantity }>`，按当日市场收购价直接卖出；
   - 同样真实结算拣选行走步数与搬运费用，并进行 FIFO 审计；
   - 用于临期生鲜清仓止损、腾出黄金货位，或低买高卖赚取行情差价。

### 3.6 开局底货与日结顺序（`END_DAY`）

- **初始状态（Day 1）**：
  - 现金：`1500` 元；
  - 初始在架库存：`A-2-01` 放 10 箱 `drink`（剩 28 天）、`B-1-01` 放 6 盒 `milk`（剩 2 天）、`C-1-01` 放 4 桶 `oil`（剩 28 天）；
  - 初始月台暂存区（`staging`）：8 盒 `snack`、6 盒 `cherry`（让玩家第 1 天即可完整体验上架、出库、订货闭环）；
  - 当日生成 3 张客户订单（覆盖常温、冷藏、重型/组合需求）与全部 6 种 SKU 的市场报价及明日趋势。
- **日结执行顺序（严格不可颠倒）**：
  1. **暂存区滞留结算**：未上架的暂存区批次每批扣滞留费 `10` 元；其中 `chilled` 商品在月台过夜寿命 `-3`，其他有保质期商品 `-1`；寿命 `<= 0` 的暂存批次报废移除。
  2. **到期未完成订单违约**：`dueDay === state.day` 且状态为 `open` 的订单标记 `expired`，扣除订单总营收 `20%`（四舍五入取整）违约金。
  3. **货架日运维与基础房租**：扣除仓库基础日费 `30` 元 + 已占用 `chilled` 格数 × `8` 元 + 已占用 `heavy` 格数 × `4` 元。
  4. **在架保质期衰减与报废**：带保质期批次按规则扣减（`chilled` 在 `chilled` 架 `-1`，在非 `chilled` 架 `-3`；非 `chilled` 均 `-1`）；寿命 `<= 0` 的批次清除并计入当日过期损耗报告。
  5. **汇总当日 `DaySummary`**（营收、采购支出、搬运拣选费、仓储与滞留费、违约金、过期件数与货值、行走总步数、FIFO 违规次数、货位利用率、期末现金）。
  6. **进入次日（`day += 1`）**：到达 `arrivalDay === newDay` 的在途单转入 `staging`；使用 seeded PRNG 生成新一天市场行情、趋势提示与客户订单。

- **每日行情**：每天为每种 SKU 抽取 80～125（含端点）的整数百分比，分别乘以基准进价和基准市场收购价，四舍五入取整，最低为 1 元。趋势按明日与今日实际整数进价的比较结果给出。
- 自由市场面板的箭头单独比较两天的实际整数收购价。日内支出合计包含采购、上架与拣选三项，日终另列仓储费及违约金。
- **第 2 天起的订单**：每日生成 2～4 张，含当日到期急单与次日到期普通单。每单含 1～3 种不重复的 SKU，每天至少有一张多 SKU 组合单。第 1～7 天的当日急单不含 `appliance`。

---

## 4. v1.0 双仓像素园区扩展规格（一日主路径 + 邻仓博弈 + 28 天双季评估）

> 本节定义以「一日四时段像素园区经营 + 邻仓互动」为核心主路径的扩展规格。第 3 节全部单仓规则（6 SKU、24 格三区货架、Return Routing 步数搬运费、FIFO 审计、自由市场出货与 `createInitialState`）保持 100% 兼容并直接复用；双仓园区模式通过 `createParkState(seed, options)` 启用，在 `GameState` 顶层挂载可选字段 `park?: ParkState`，并初始化 `warehouses.player` 与 `warehouses['rival-b']`。

### 4.1 经济与叉车运力耦合口径（方案 B1）

- **纯进销差价**：取消人为固定补贴，收入全部来自老客户订单货款、中标急单货款与自由市场出货。
- **叉车车队与运力格**：
  - A 仓与 B 仓各自备 **`2` 台叉车**，每台叉车每日提供 **`2` 格班次运力**（自备满额 **`4` 格**）。
  - 单张订单运力格规则 `calculateOrderWorkload(items, isRush)`：
    - 满足以下任一条件为 **`2` 格**：① 属于公告板急单（`isRush === true`）；② 包含重型商品（`oil` 或 `appliance`）；③ 订单品项行数 `>= 3`；④ 订单总件数 `>= 10`；
    - 其余常规轻小单为 **`1` 格**。
  - 自由市场出售（`SELL_TO_MARKET`）走买方自提通道，仅按第 3.2 节结算拣货步数费，不消耗发运叉车运力格。
  - **设备安全硬约束**：发运订单前严格校验 `fleet.usedWorkloadSlots + workload <= availableCapacitySlots`，其中可用总运力 `availableCapacitySlots = (ownedCount - lentToNeighbor + publicRented + borrowedFromNeighbor) * 2`；运力不足硬拒绝，返回 `ERR_INSUFFICIENT_CAPACITY`（严禁超载硬发）。
- **三元互斥费率**（与教材第 7 章临界分位 $q^* = 0.625$ 严格同构）：
  - 自备作业费 $C_1 = 50$ 元/台·天；
  - 自备闲置费 $C_2 = 30$ 元/台·天（与作业互斥取一；借给邻居的自备车按作业车计费 `50` 元，租金归己方）；
  - 门口公共外租保底费 $C_3 = 100$ 元/台·天（每租 1 台立增 `2` 格当日运力）；
  - 当日自备作业台数 = `min(ownedCount - lentToNeighbor, ceil(usedWorkloadSlots / 2) - publicRented - borrowedFromNeighbor)` 的非负截断值 + `lentToNeighbor`（即先消耗自备未借出车，再耗外租/借入车；具体结算为：`ownNeeded = max(0, ceil(usedWorkloadSlots / 2) - publicRented - borrowedFromNeighbor)`，但不得超过 `availableOwn = ownedCount - lentToNeighbor`；`workingOwned = min(availableOwn, ownNeeded) + lentToNeighbor`，`idleOwned = ownedCount - workingOwned`）。
  - 借车合作剩余区间：`[C1 - C2, C3] = [20, 100]` 元，单台合作剩余 `80` 元。

### 4.2 园区订单批量与周内波峰

- 园区模式初始现金：`2000` 元（A、B 仓初始货位与底货均适配日常周转，保证第 1 天即存在收货、理货、老单与急单空间）。
- 园区老单批量贴近 24 格货架自然容量：轻货（`drink`/`snack`/`milk`/`cherry`）每行 `4~8` 件，重货（`oil`/`appliance`）每行 `2~4` 件；第 1~7 天当日到期单不含 `appliance`。
- **周内波峰**：按 7 天为一周，周六、周日（`day % 7 === 6 || day % 7 === 0`）为周末高峰：老单生成数量由平时 `2~3` 单提升至 `3~4` 单，且急单规模与双格大单占比抬升。
- **每日急单（公告板）**：每天生成 `1` 张当日到期急单（`workloadSlots = 2`，1~2 种 SKU），客户封顶价 `ceilingPrice = Math.round(sum(qty * baseOrderPrice) * 1.28) + 60`（溢价覆盖急单运力与毛利空间）。

### 4.3 一日四时段状态机与两道硬闸门

每日依次流转 4 个阶段（`park.phase`）：

1. **`morning`（早间：收货摆架、看老单、看隔壁）**
   - 可执行 `PUTAWAY`、`QUICK_PUTAWAY`（一键按月台批次顺序及匹配区优先近月台自动上架，逐批复走 `putaway` 同口径计费与事件；月台为空返回 `ERR_STAGING_EMPTY`，完全无可用合规空位返回 `ERR_NO_SUITABLE_SLOT` 且状态不变；若部分上架后月台仍有剩余批次未装完，保留已上架结果与月台余量，并在 `events` 末尾追加 `{ type: 'WARN_PUTAWAY_PARTIAL', remainingBatches, remainingUnits }`，前端显式告警已上架格数及月台剩余批数与件数）、`SELL_TO_MARKET`；
   - 玩家走去公告板发起 `ENTER_BIDDING` 进入 `bidding`（或直接提交 `SUBMIT_RUSH_BID`）。
2. **`bidding`（上午：急单拆项自算暗标 — 硬闸门 1）**
   - 公告板仅展示货品清单、运力格数与客户封顶价，**不提供系统参考成本**；
   - 玩家提交 `SUBMIT_RUSH_BID`：选择放弃 `{ pass: true }`，或自行核算并拆项填报 `{ pass: false, goodsBid, serviceBid }`（均为非负整数，总报价 `totalBid = goodsBid + serviceBid` 须满足 `1 <= totalBid <= ceilingPrice`，否则返回 `ERR_BID_INVALID`）；
   - B 仓 AI 同步给出确定性密封报价（或放弃）；双方报价有效时 **总价低者得**，平价时按确定性规则（历史履约率高者胜，相同则由 `rngState` 裁定）；
   - 中标方的 `orders` 立即追加该急单（单价折算使整单营收精确等于中标 `totalBid`），随后自动切入 `dispatch`，并判定 B 仓今日是否缺车/缺货从而挂出 `neighbor.activeRequest`。
3. **`dispatch`（白天：手动配货派车 + 外租亭保底 / 敲 B 仓窗双向协商）**
   - 可执行 `PUTAWAY`、`QUICK_PUTAWAY`、`FULFILL_ORDER`（默认手动点格配货，前端提供只读 `recommendFifoPicks` 可选高亮开关）、`BUY_SPOT`（门口现货）、`SELL_TO_MARKET`（门口自由市集）、`RENT_PUBLIC_FORKLIFT`（门口保底 ¥100 租 1 台车）、`NEGOTIATE_NEIGHBOR`、`RESPOND_NEIGHBOR_REQUEST`；
   - 白天也可执行 `FULFILL_BATCH_ORDERS`。波次运力格为各单 `calculateOrderWorkload` 之和，受同一设备安全上限约束。整波只记 `pickingTrips += 1`，按合并路线累计步数。只读的 `recommendBatchFifoPicks` 给出合并需求的 FEFO/FIFO 推荐；`compareBatchPicking` 仅比较显式传入的完整清单与按所选顺序从剩余库存分别拣货的费用和步数，缺货或清单无效时返回 `null`。界面在手工清单未配齐时可传入推荐清单并标明为参考预估。
   - 准备发车收班时触发 `SETTLE_EVENING`（**硬闸门 2**）。
4. **`evening`（晚上：傍晚发车结账弹流水 → 晚间提前订货 → 打烊进次日）**
   - `SETTLE_EVENING` 执行当日最终营业结算（A/B 双仓当日到期未发订单违约、双方叉车作业/闲置费、房租与货架运维费、月台滞留费、保质期衰减报废，生成完整 `ParkDayLedger` 与 `DaySummary`，B 仓执行当日履约与自动运营），进入 `evening` 晚间订货窗口；
   - `evening` 阶段可按明日行情执行 `BUY_STANDARD`（1~7 天提前期采购，扣减结账后可用现金并记入次日/晚间备货记录），完成后提交 `SLEEP_NEXT_DAY` 进入 `day + 1` 早间（早班到货入 `staging`，生成新行情、周内订单与急单，重置每日叉车与谈判计数）。`SLEEP_NEXT_DAY` 须在 `evening` 阶段且 A/B 双仓均已完成当日 `SETTLE_EVENING` 结账（当日 `DaySummary` 与 `ParkDayLedger` 已生成）时方可执行；若阶段不符或尚未完成当日结账，统一返回 `ERR_WRONG_PHASE` 且状态保持不变。

#### 园区运单风险、入库质检与索赔（M7）

已有库存批次缺少质量记录时，按无风险、无次品、未检处理。出库与邻仓转移保留记录缺省状态，首次成功质检后登记检验结果。

两仓共用按批号索引的 `park.lotQuality`。首日在架和暂存底货均为 `{ tag: 'clean', hiddenDefects: 0, sampleDetects: false, inspected: false }`。应急现货为 clean、无次品、已检。环境游标每日先抽明日预报，再依次处理玩家、邻仓的实际早班到货。每批抽 0..99，0..64 为 clean。晴、云天 65..84 为 bumpy（颠簸压痕），85..99 为 damp（雨途受潮）。雨天 65..74 为 bumpy，75..99 为 damp。风险批且至少两件时，从 1 到 `max(1, floor(quantity * rate))` 抽次品数，两类风险的 rate 分别为 0.25、0.30，其余为零。每批再预抽 `randomInt(0, 99) < 80` 作为抽检结果。选择免检可直接上架或发运。

- 早间或白天对月台批次执行 `INSPECT_BATCH`。抽检（sample）4 元，全检（full）10 元。非法模式、批次缺失、重复质检、现金不足或时段不符均拒绝。全检或命中预抽的抽检一次剔除全部次品，退原进价并另补 `ceil(refund * 0.25)`，空批移除。抽检漏检保留次品，每批仅可检一次。事件 `BATCH_INSPECTED` 给出模式、检出件数、退款和补偿。
- 拆分上架及邻仓交易按 `round(hiddenDefects * movedQty / totalQty)` 给新批号分配次品，余数留在原批。运单标识、检验状态和预抽结果随批继承。
- 交付客户时按每个批次的 `ceil(hiddenDefects * shippedQty / totalQty)` 扣除已发次品。按单或整波的成交总额除以总件数得到加权平均单价，一次扣除 `round(shippedDefects * avgOrderUnitPrice * 2.5)`，允许现金变负。市场自提仅扣已售次品。临期交易或邻仓求助成交带出次品时，林叔在该笔正常信任变动上额外减 25，沿用信任上下限。
- 每仓每日记录 `inspectionSpend`（质检人工费）、`supplierCompensation`（退款加补偿）、`qualityPenalties`（客户索赔）与 `crossDockBatches`（月台直发批数），随营业日入账。

#### 园区货位隔离与气象养护（M8）

- **相邻格**限同仓、同巷道的两个不同货位：同列前后紧邻（序号差 2），或同排左右正对（01/02、03/04、05/06）。斜对角、跨巷道及隔格存放均可隔离。粮油与礼盒、鲜奶或车厘子相邻会串味。非冷藏架上的鲜奶或车厘子与礼盒或家电相邻会结露返潮。园区上架预览给出冲突邻格及 `WARN_INCOMPATIBLE_ADJACENT`，执行时仍可上架并发出同名事件。
- **日结互容检查**使用当晚衰减前的在架快照。处于冲突对中的礼盒、鲜奶、车厘子额外减寿 1 天，家电每格收 8 元除潮费，粮油无损。每个受罚格每天计一次 `compatibilityViolations`，多个冲突邻居不重复处罚。移走冲突货物后当晚免罚。
- **天气与预报**共用独立环境游标，初值为 `((seed >>> 0) ^ 0x9e3779b9) >>> 0`。首日固定晴天，两仓库内湿度均为 58%，门窗均密封。开局抽一次 0..99 生成明日预报并保存推进后的游标：0..44 晴、45..74 云、75..99 雨。打烊后旧预报成为新一天的天气，再抽下一份预报，最后按新天气生成早班到货运单。
- **湿度调控**按仓独立。早间与白天可免费执行 `SET_VENTILATION` 切换通风（ventilate）或密封（seal），其余模式返回 `ERR_INVALID_VENTILATION_MODE`。同一时段密封时可用 `APPLY_DESICCANT` 支付 12 元，立即降低 18 个百分点，最低 40%。开窗时返回 `ERR_VENTILATION_OPEN`，余额不足返回 `ERR_INSUFFICIENT_CASH`，其他阶段返回 `ERR_WRONG_PHASE`。库内湿度和门窗设置跨日延续。
- **日终湿度**取结算当日室外湿度，晴 48%、云 66%、雨 88%。自然通风时 `nextH = round(curH * 0.4 + outdoorH * 0.6)`。密封时 `nextH = min(92, curH + (雨天 ? 5 : 2))`。仅当 `nextH > 75`，常温架、重型架上的礼盒额外减寿 1 天，家电每格收 10 元防潮除锈费。每个受罚格记一次 `humidityViolations`。互容与超湿惩罚独立叠加，寿命耗尽按原批次进价计入当日损耗。B-1 冷藏架和月台均不参与超湿惩罚。
- 两仓分别在园区当日活动与日账记录上述违规格数、生石灰支出 `desiccantSpend` 和家电养护费 `maintenanceFees`。库存养护评分将互容、超湿与温控错放合计为养护违规次数，沿用原温控项的归一化与权重。邻仓与同种子基准在晴天湿度超过 60% 时开窗，云天、雨天闭库。

**仓储保管费与天气折价**

- 两仓日结分别按衰减、报废前实际占用的货位收费，每格每晚 1 元，含当晚报废的批次。空格不收费，月台沿用滞留费。保管费从现金扣除并在日账单列为 `storageFees`。同批占 2 格存 3 晚为 6 元，合规集中为 1 格则为 3 元。
- 当各仓结算湿度严格超过 75%，非冷藏架上的零食礼盒和小家电每晚累计折损 5 个百分点，最多 15%。折损与既有减寿和养护费独立叠加，干燥夜保留已有折损。库存估值在原有批次估值上乘剩余价值比例，自由市场用当日市场价乘该比例，整笔销售额合计后按元四舍五入。合同订单按原条款结算。市场价 100 元、原估值 80 元的货物受潮两晚后分别为 90 元、72 元。
- 拆批、移库、跨仓转移保留折损。只有折损相同且符合原有合并条件的批次可以合并，否则返回 `ERR_SLOT_OCCUPIED`。
- 双仓存档以 `legacyEconomyThroughSeq` 记录按旧规则执行的最后一个命令序号，新局为 0。旧快照按原规则完整核验后，以最后一个已保存命令为分界，后续命令执行新规则。历史日账不补记保管费，交易明细重放沿用同一分界。

#### 园区储位优化与设施改造（M9）

拆单与波次费用比较沿用同一日的越库免单额度。拆单时分别计算每趟涉及的月台批数，再对所有趟合计使用一次剩余额度。

早间和白天可执行 `RELOCATE_SLOT { fromSlotId, toSlotId, quantity }`。依次检验同格、货格存在、源格有货、正整数件数且不超余量、重货仅入重型架。目标非空时，只有 SKU、剩余寿命、单位进价相同且双方均无隐藏次品的批次可合并。合并保留目标批号和质量记录，入库日取较早者。整批移入空位保留原批号，拆批移入空位按上架规则生成批号并按比例分摊次品。空格与合并均受目标有效容量约束。失败依次返回 `ERR_SAME_SLOT`、`ERR_SLOT_NOT_FOUND`、`ERR_INSUFFICIENT_STOCK`、`ERR_INVALID_QUANTITY`、`ERR_WEIGHT_EXCEEDS_RACK`、`ERR_SLOT_OCCUPIED`、`ERR_SLOT_CAPACITY_EXCEEDED` 或 `ERR_INSUFFICIENT_CASH`，不改状态。

同巷道步数为两格 accessY 之差的绝对值。跨巷道步数为 `|x1-x2| + min(y1+y2-2, 10-y1-y2)`，坐标取通道站立点。实际步数入 totalSteps，短驳费 `max(2, steps) × SKU 单步费率` 扣现金并入 putawayFees，搬运件数入 handledUnits，无需发运班次。移入后与相邻格冲突时发出 WARN_INCOMPATIBLE_ADJACENT 并累计一次 compatibilityViolations，当晚上架养护检查另计。

`analyzeEiqSlotting(state, windowDays = 7)` 按生成日统计玩家最近含今天的连续七天老单及中标急单，包含已完成、过期与开放订单。IQ 为 SKU 件数之和，IK 为出现的订单行数，EQ 为单均件数，EN 为单均不同 SKU 数。无订单时均值为 0。按 IK、IQ 降序排列，同分沿用 SKU_IDS 顺序，每两名分别归入 A、B、C。C 占前排（y=2）即建议腾位；A 在深排（y=4）且匹配架区前排有空格或 C 货时建议前移，占用的 C 格须先腾空。

`UPGRADE_FACILITY { facilityId }` 在早间、白天和晚间可用，每仓独立且每项限购一次。暗标、未知设施、重复购买与余额不足分别返回 ERR_WRONG_PHASE、ERR_INVALID_FACILITY、ERR_ALREADY_UPGRADED、ERR_INSUFFICIENT_CASH。造价计入采购支出，晚间购买同步更新当日收盘。park.upgrades 初始为两仓各一空数组。M8 存档按原动作重放核验，未购买过设施的旧快照补入两仓空清单。

| 设施          | 造价（元） | 效果                                                                                                   |
| ------------- | ---------: | ------------------------------------------------------------------------------------------------------ |
| aisle_tier_A2 |        600 | A-2 常温架增设二层横梁                                                                                 |
| aisle_tier_A1 |        550 | A-1 常温架增设二层横梁                                                                                 |
| aisle_tier_C1 |        750 | C-1 托盘架增设二层横梁                                                                                 |
| aisle_tier_B1 |        850 | B-1 冷藏架增设二层横梁                                                                                 |
| dock_canopy   |        550 | 当日剩余免单批数为 max(0, 2 − 已越库批数)，超出部分每批 3 元。月台过夜每批 5 元，月台生鲜每夜减寿 2 天 |
| air_curtain   |        650 | 晴天取 min(62, round(0.4 × 库湿 + 0.6 × 48))，阴雨取 min(62, 库湿 + 1)。每个占用冷藏格日耗电费 6 元    |

单列堆垛的可堆层数为 `min(floor(H/h), floor(W/w), 1 + floor(Wcrush/w))`。H 为有效净高，h 为单件高度，W 为该列允许承重，w 为单件重量，Wcrush 为底层包装可承受的上方重量。

游戏将三项约束折算成每格件数。`slotEffectiveCapacity(state, owner, slotId, skuId)` 统一约束手动上架、快捷上架和移库。经典仓或未加固巷道使用基础容量。加固巷道的有效容量为 `floor(基础容量 × 包装倍率)`，饮料、粮油、家电为 1.5 倍（30、15、9），零食、鲜奶、车厘子为 1.25 倍（18、18、15）。地面仍为 24 格，每格存放一个批次。

### 4.4 B 仓（AI 邻居）可观测边界、3 种性格与双向协商

- **矮围栏肉眼可见信息 `getNeighborObservation(state)`**（人–机同构观测，严禁暴露现金/底牌）：
  - `idleForklifts`: 当前停在 B 仓车位的闲置叉车数（`0 | 1 | 2`）；
  - `rackFill`: `{ ambient, chilled, heavy }` 各区已占格数/总格数与是否存在剩余 1 天临期鲜货；
  - `mood`: `'friendly' | 'neutral' | 'cold'`（由 `trust` 映射）；
  - `activeRequest`: B 仓是否挂出缺车或某 SKU 缺货求援气泡（仅暴露需求类型与数量，不暴露 B 仓现金）。
- **三种可复现性格**（`NeighborPersonality`）：
  1. `rational`（老陈 · 只算自家账型）：`trust` 权重 0，交易期望拿走约 65% 合作剩余（借车底价约 `72` 元，还价约 `78` 元）；
  2. `reciprocal`（林叔 · 重人情记仇型）：维护跨日信任分 `trust ∈ [-100, +100]`。昨日合作公道或主动相助 `+18~+25`（熟人借车可低至 `42~52` 元）；昨日趁火打劫狠宰（要价超过可接受区间 80%）`-35`（抬价至 `82~92` 元，`trust <= -40` 直接拒绝借车/卖货，需玩家主动让利修复）；
  3. `opportunistic`（周老板 · 精明趁火打劫型）：平时报价中等（借车约 `60` 元），一旦观测到 A 仓当日缺车压力大（如刚中标急单且剩余老单总运力超自备 4 格），立刻抬价至约 `84~92` 元卡在门口外租 `100` 元下方。
- **双向协商 4 类动作（每项每日最多 2 轮报价，2 轮未成即关闭该项谈判）**：
  - `borrow_forklift`：向 B 仓借 1 台闲车（要求 B 仓确实有闲置自备车，否则返回 `ERR_NEIGHBOR_NO_FORKLIFT`）；
  - `buy_stock`：向 B 仓买指定 SKU 余货（不可动用 B 仓今日履约保留量，货物直接进入 A 仓 `staging`，否则返回 `ERR_NEIGHBOR_NO_STOCK`）；
  - `sell_expiring`：将 A 仓货架上 `remainingDays === 1` 的临期鲜货匀给 B 仓（非临期返回 `ERR_NOT_EXPIRING`，B 仓仅在当日有可用需求或折价空间时接手）；
  - `RESPOND_NEIGHBOR_REQUEST`：回应 B 仓主动求助（借出己方 1 台闲车或从己方指定货位卖余货给 B 仓），由玩家开价，直接影响成交与次日 `trust`。

### 4.5 无限连续经营与 28 天双季滚动五维课程评分

- 游戏支持无限连续经营，每 **14 天（1 季）** 在办公桌产出阶段体检报告，每满 **28 天（2 季）** 输出完整**五维课程成绩单 `PerformanceReport`**（后续可每 14 天滚动重评最近 28 天，或导出完整实验日志 JSON）。
- **期末净资产（杜绝期末清仓刷分）**：
  `netWorth = cash + round(sum(healthyShelfUnits * unitCost * 0.85) + sum(expiring1DayUnits * unitCost * 0.30) + sum(inTransitCost * 0.95))`（月台滞留货不计残值）。
- **五维加权总分（满分 100）**：
  1. **净资产盈利（35%）**：`(期末净资产 - 期初净资产) / 期初净资产` 映射至 0–100，并附带同 Seed 基准 AI（`runBaselineAgent`）相对比值；
  2. **履约与服务水平（20%）**：按期完成订单数 / 到期总订单数（含老单与中标急单）；
  3. **储位规划与作业效率（15%）**：综合单件平均搬运步数与 FIFO/FEFO 合规率；
  4. **库存控制与安全养护（15%）**：综合过期损耗率、月台通道滞留次数、温控错放违规与应急现买依赖度；
  5. **运力调度与多仓协同（15%）**：综合叉车有效利用率与跨仓协作相对门口保底通道省下的合作留存利润。

### 4.6 表现层安全规范与北京时间昼夜光影（仅限 `apps/web`）

- 园区像素场景强制满足物流安全视觉规范：库内人车分流（办公隔离与防撞柱、白色人行道、黄虚线叉车区、`5 km/h` 限速牌）、消防与疏散（干粉灭火器、消火栓、`EXIT` 绿灯）、月台装卸坡道净空 + 旁侧独立托盘暂存区 + 卡车端正倒泊配防溜车轮挡、货架墙距线 + 重型立柱护脚 + 冷库温显（`2°C / 60%`）与透明冷帘、院内步行区与底部卡车路物理隔离（护栏/道闸/斑马线）且 B 仓协商窗位于院内纵向矮围栏左侧。
- 昼夜色彩由前端读取**北京时间（UTC+8 / `Asia/Shanghai`）**实时切换：`06:00–17:59` 呈白昼效果，`18:00–05:59` 呈黑夜效果（夜幕遮罩 + 暖黄办公台灯/吊灯/外租亭暖光/冷库冷光/绿色 `EXIT` 应急自发光）。

---

方向键与点击行走共享每秒 195 世界像素。方向输入先归一化，再乘经过时间。点击行走以剩余路径距离为上限，抵达终点即停。

## 5. 仓库目录规划

```text
E:\学校\毕设\Store\storage
├── AGENTS.md
├── package.json                # npm workspaces 根脚本（typecheck / test / build / format）
├── tsconfig.base.json
├── docs/
│   ├── ARCHITECTURE.md
│   └── ROADMAP.md
├── packages/
│   └── game-core/              # 纯 TS 仿真内核 + Action 协议 + Vitest 单测
├── apps/
│   └── web/                    # React + Vite 前端 + StorageAdapter 本地存档
└── (未来阶段新增)
    ├── apps/server/            # Fastify + MongoDB + Redis 权威校验后端
    └── deploy/                 # Docker Compose + Nginx/Caddy
```
