# 仓储经营与多智能体博弈系统 — 架构与领域规格（v0.1 基线）

> 本文档是 `E:\学校\毕设\Store\storage` 仓库的单一事实来源。所有规则公式、货位拓扑、数据结构与同步协议以此为准。

---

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
- **横向干道**：前横干道 `y = 1`（连接 Dock 与全部纵向通道），后横干道 `y = 5`（为 v0.2 S-shape 穿越拣选预留）。
- **4 条纵向通道**，每条通道左右两侧各 3 格纵深（`y = 2` 近月台黄金位、`y = 3` 中段、`y = 4` 深处）：

| 区域 | 货架类型 (`rackType`) | 通道 `accessX` | 货位列 `x` | 格位编码（6 格/通道） | 格数 | 日运维费（仅占用格扣费） |
| :--- | :--- | :---: | :---: | :--- | :---: | :---: |
| **A 区左** | `ambient`（常温轻型架） | `1` | `0`, `2` | `A-1-01`..`A-1-06` | 6 | 0 元/格·天 |
| **A 区右** | `ambient`（常温轻型架） | `4` | `3`, `5` | `A-2-01`..`A-2-06` | 6 | 0 元/格·天 |
| **B 区** | `chilled`（冷藏保鲜架） | `7` | `6`, `8` | `B-1-01`..`B-1-06` | 6 | 8 元/格·天（冷库电费） |
| **C 区** | `heavy`（重型托盘架） | `10` | `9`, `11` | `C-1-01`..`C-1-06` | 6 | 4 元/格·天（维护费） |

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
- **搬运单步费率**：
  - `ambient` / `chilled` 商品：`1` 元/步；
  - `heavy` 商品：`2` 元/步；
  - 上架成本 = `singleWaySteps(slot) * 2 * sku.handlingCostPerStep`；
  - 一次出库拣选成本 = `tripSteps(usedSlots) * max(usedSkus.handlingCostPerStep)`。

### 3.3 六种基础 SKU 配置

| `skuId` | 名称 | 商品属性 (`storageClass`) | 单格容量 | 提前期 (`leadTimeDays`) | 基准进价 | 应急现货价 | 基准订单价 | 基准市场收购价 | 适宜保质期(天) | 单步搬运费 |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `drink` | 瓶装饮料 | `ambient` | 20 | 1 | 10 | 14 | 18 | 12 | 30 | 1 |
| `snack` | 精品零食礼盒 | `ambient` | 15 | 2 | 25 | 34 | 40 | 28 | 14 | 1 |
| `milk` | 巴氏鲜奶 | `chilled` | 15 | 1 | 18 | 25 | 32 | 20 | 3 | 1 |
| `cherry` | 进口车厘子 | `chilled` | 12 | 3 | 50 | 68 | 84 | 54 | 4 | 1 |
| `oil` | 整托粮油基材 | `heavy` | 10 | 3 | 60 | 81 | 95 | 66 | 30 | 2 |
| `appliance` | 家用小家电 | `heavy` | 6 | 7 | 140 | 189 | 230 | 155 | `null`（不过期） | 2 |

### 3.4 货架存放约束（单格单批次原则）

1. **单格单批次**：每个货位同一时间最多存放 1 个批次（`batch`）。向已有同批次/不同批次的非空货位上架时，**若非空即返回 `ERR_SLOT_OCCUPIED`**（v0.1 保持一格一批极度清晰；暂存区一批货支持按数量拆分上架到多个空位）。
2. **容量校验**：上架数量必须为正整数，且不超过暂存区该批次剩余数量与目标 SKU 的单格容量 `slotCapacity`，否则返回 `ERR_INVALID_QUANTITY` / `ERR_SLOT_CAPACITY_EXCEEDED`。
3. **重型货硬约束**：`storageClass === 'heavy'` 的商品**只能放入 `heavy`（C 区）货架**；尝试放入 `ambient` 或 `chilled` 架时硬拒绝，返回 `ERR_WEIGHT_EXCEEDS_RACK`。
4. **生鲜错放惩罚**：`storageClass === 'chilled'` 的商品允许应急放入 `ambient` 或 `heavy` 架，但日结时保质期**额外加速衰减**（每天减 `3` 天而非 `1` 天），上架结果事件附带明确警告 `WARN_CHILLED_MISPLACED`。
5. **常温放冷藏/重型**：允许放入，但会按所放货架照常扣除每日冷库电费（`8` 元）或重型维护费（`4` 元），上架结果事件附带提示 `WARN_RACK_COST_SUBOPTIMAL`。

### 3.5 采购、在途与双通道出库

1. **标准采购（`BUY_STANDARD`）**：按当日市场采购价付款，生成在途采购单 `PurchaseOrder`（`arrivalDay = state.day + sku.leadTimeDays`）；到货当天早上自动转入月台暂存区 `staging`。
2. **应急现货采购（`BUY_SPOT`）**：按当日应急现货价（约当日采购价 × `1.35` 向上取整）付款，**立即进入月台暂存区 `staging`**，用于紧急补缺防卡死。
3. **出库通道 A — 客户订单（`FULFILL_ORDER`）**：
   - 玩家指定一张未完成订单 `orderId` 与手动挑选的货位拣货清单 `picks: Array<{ slotId, quantity }>`；
   - 校验所有订单需求项数量**精确凑齐**、所选货位库存足够；
   - 扣减货位库存（扣光则清空该格），计算 `tripSteps` 与拣选费，发放订单货款并扣除拣选费；
   - **FIFO 审计**：若本次出库的某 SKU 在仓库中存在**剩余保质期更短（或入库日更早）但未被优先取完**的其他货位批次，记录 `FIFO_VIOLATION` 事件计入当日统计（不阻断出库，留给玩家复盘与后续评分）。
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
  6. **进入次日（`day += 1`）**：到达 `arrivalDay === newDay` 的在途单转入 `staging`；使用 seeded PRNG 生成新一天市场行情、趋势提示与客户订单（2~4 张，含当日急单与次日普通单）。

---

## 4. 仓库目录规划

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
