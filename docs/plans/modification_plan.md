# `Store/storage` 像素双仓园区重构 — 完整修改方案

> **总原则**：以「一日四时段像素园区经营 + 邻仓博弈」作为核心主路径；`Store/storage` 原有全部仓储深度能力（24 格三区货架、6 SKU 与 1~7 天提前期、Return Routing 步数搬运费、FIFO/FEFO 审计、自由市场出货、完整账本与 JSON 存档）**零损失保留**，全部作为扩展深度挂载到园区对应的物理站点中。严格遵守 [AGENTS.md](file:///e:/学校/毕设/Store/storage/AGENTS.md) 架构红线（纯 TS 内核零浏览器依赖、反过度防御、先改文档再改代码）。

---

## 一、目标架构总览（主路径 × 扩展功能 × 兼容边界）

```mermaid
flowchart TB
    subgraph Core["packages/game-core（纯 TS 确定性内核 · 零 DOM/时钟依赖）"]
        Legacy["原有单仓 v0.1 能力（100% 保持原签名与测试全绿）<br/>createInitialState · 6 SKU · 24格三区 · Return Routing · FIFO · 自由市场"]
        Park["新增园区扩展层 createParkState(seed, opts)<br/>四时段状态机 · 运力格与50/30/100 · 拆项暗标 · B仓3性格与跨日记忆<br/>周内波峰 · 28天双季五维课程评分 · 同Seed基准AI对照"]
        Park -->|"直接复用核心规则"| Legacy
    end

    subgraph Web["apps/web（全屏 2.5D 像素园区表现层）"]
        Lighting["北京时间昼夜光影控制器<br/>UTC+8 06:00–17:59 白昼 / 18:00–05:59 黑夜+暖光照明"]
        Scene["安全合规像素园区引擎<br/>WASD/点击寻路 · 人车分流/防撞/消防/冷库/矮围栏实景<br/>A仓货箱叉车 · 隔围栏可见B仓闲车与老板气泡 · 进出卡车"]
        Modals["站点像素浮窗（不铺满屏幕报表）<br/>月台货架(快捷理货+手动配货/FIFO高亮) · 公告板(拆项暗标)<br/>外租亭(外租/现买/自由市场) · B仓窗(双向谈价) · 办公桌(流水/订货/季评)"]
        Storage["ParkStorageAdapter（严格 JSON 边界校验 + v1 存档兼容）"]
    end

    Scene --> Modals
    Lighting --> Scene
    Modals -->|"dispatchAction"| Core
    Modals --> Storage
```

---

## 二、阶段一：单一事实来源文档更新（先改文档，再改代码）

1. **[ARCHITECTURE.md](file:///e:/学校/毕设/Store/storage/docs/ARCHITECTURE.md)**：补充 `v1.0 双仓像素园区领域规格` 章节，写明：
   - 方案 B1 经济与叉车运力口径（2 格/台、$\lceil W/2 \rceil$ 整车折算、`50 / 30 / 100` 三元费率、纯进销差价与园区订单批量）；
   - 四时段状态机（`morning → bidding → dispatch → evening`）及两道博弈闸门；
   - 拆项自算暗标协议（`goodsBid + serviceBid = totalBid`，无系统参考成本提示）；
   - B 仓 3 种可复现规则性格（`rational` / `reciprocal` / `opportunistic`）、跨日 `trust` 记忆、每日每项 2 轮上限、矮围栏可观测边界；
   - 无限连续经营 + 周内波峰 + 每 14 天季报 / 每 28 天两季滚动五维课程评分公式与期末净资产口径；
   - 物流安全硬约束（严禁叉车超载发运、重型防塌架、生鲜温控与通道净空审计）。
2. **[ROADMAP.md](file:///e:/学校/毕设/Store/storage/docs/ROADMAP.md)**：对齐当前迭代里程碑状态。

---

## 三、阶段二：`packages/game-core` 纯 TS 内核改造

> **零回归策略**：在 `GameState` 顶层增加可选字段 `park?: ParkState`。原有 `createInitialState(seed)` 不初始化 `park`，故原有 4 套单元测试（`layout-market`、`purchase-storage`、`outbound`、`day-end-replay`）**一行不改全部通过**。

### 3.1 新增与修改文件清单

| 文件路径                                                  | 职责与核心设计                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| :-------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/game-core/src/config/park.ts` _(新增)_          | 园区常量配置：`ownedForklifts=2`、`slotsPerForklift=2`、费率 `50/30/100`、周末波峰系数、性格参数表、14 天/28 天评分权重（35/20/15/15/15）与净资产折价系数（健康存货 `0.85`、临期 1 天 `0.30`、在途 `0.95`）。                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `packages/game-core/src/core/types.ts` _(扩展)_           | 导出 `DayPhase`、`NeighborPersonality`、`RushOrder`、`FleetDayState`、`NeighborState`、`NeighborHelpRequest`、`ParkDayLedger`、`PerformanceReport`、`ParkState`、新增 `GameAction` 联合分支、新增 `DomainEvent` 与 `ActionErrorCode`（如 `ERR_WRONG_PHASE`、`ERR_INSUFFICIENT_CAPACITY`、`ERR_BID_INVALID`、`ERR_NEGOTIATION_CLOSED`、`ERR_NEIGHBOR_NO_FORKLIFT`、`ERR_NEIGHBOR_NO_STOCK`、`ERR_NOT_EXPIRING`）。                                                                                                                                                                                                                                      |
| `packages/game-core/src/core/park/workload.ts` _(新增)_   | 订单运力格折算 `calculateOrderWorkload(items, isRush)`（轻小单 1 格、含重型/3 品类/总件数≥10/急单 2 格）、所需整车数 `Math.ceil(slots / 2)`、可用总运力计算与超载硬校验。                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/game-core/src/core/park/generator.ts` _(新增)_  | 园区双仓日生成：为 A/B 仓生成匹配 24 格货架的自然批量老单（含周内波峰：周六/周日 `day % 7 === 6                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |     | 0` 单量与大单比例抬升），以及每日 1 张公告板急单（2 格运力 + 合理封顶价）。 |
| `packages/game-core/src/core/park/neighbor.ts` _(新增)_   | B 仓 AI 纯函数引擎：<br>① 矮围栏观测提取 `getNeighborObservation(state)`（只返回闲车数、三区满度/临期预警、神态与求助，严禁泄露现金与底牌）；<br>② 上午暗标出价策略（按性格 + 自身库存/运力决定出价或放弃）；<br>③ 白天双向协商裁定（借车、买余货、接手 A 仓剩 1 天鲜货、以及 B 仓自身缺车/缺货主动发求助由 A 仓反开价，严格执行每项每日 2 轮上限 + 跨日 `trust` 更新）；<br>④ 晚间 B 仓自动理货、履约发运与按提前期补货。                                                                                                                                                                                                                             |
| `packages/game-core/src/core/park/rules.ts` _(新增)_      | 新增主路径动作纯函数：<br>- `quickPutaway`（按最优匹配区+近月台批量调用 `putaway` 同口径逻辑）；<br>- `enterBidding`（`morning → bidding`）；<br>- `submitRushBid`（校验 `goodsBid` + `serviceBid` ≤ 封顶价，同步揭晓 B 仓报价，价低者得，进 `dispatch` 并判定 B 仓是否挂求助）；<br>- `rentPublicForklift`（扣 ¥100 增 1 台外租车 = +2 格）；<br>- `negotiateNeighbor` & `respondNeighborRequest`；<br>- `settleEvening`（傍晚闸门 2：结清当日双方履约/违约、叉车作业/闲置/外租费、货架运维、滞留、过期衰减，记录完整 `ParkDayLedger`，进 `evening` 晚间订货窗口）；<br>- `sleepNextDay`（晚间订货完打烊进次日，早班卸货 + 生成次日行情/订单/急单）。 |
| `packages/game-core/src/core/park/evaluation.ts` _(新增)_ | 课程成绩量化与教学辅助：<br>- `recommendFifoPicks(state, orderId)`：只读返回 FEFO/FIFO 优先货位列表（供手动配货界面可选高亮）；<br>- `evaluatePerformance(state, windowDays)`：计算 14 天季报与 28 天双季滚动五维得分（净资产盈利 35%、履约服务 20%、储位与步数效率 15%、库存与安全养护 15%、运力与邻仓协同 15%）与 S/A/B/C 评级；<br>- `runBaselineAgent(seed, days, personality)`：用同一套 `getNeighborObservation` 和 `dispatchAction` 跑出同 Seed 基准 AI 对照线。                                                                                                                                                                                |
| `packages/game-core/src/core/rules/outbound.ts` _(扩展)_  | 当 `state.park` 存在时：`FULFILL_ORDER` 仅允许在 `dispatch` 阶段执行、强制校验剩余叉车运力格充足（防超载硬拒绝 `ERR_INSUFFICIENT_CAPACITY`）并扣减今日已用运力格；`SELL_TO_MARKET` 保持不占发运叉车格，随时可清临期/套利。                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `packages/game-core/src/core/engine.ts` _(扩展)_          | 导出 `createParkState(seed, options)`，在 `execute()` 中接入全部园区动作。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

---

## 四、阶段三：物流安全合规像素美术与资产制备

将你已认可的空间布局（左 A 仓、中公共院子、右 B 仓、底部全宽卡车道）做**全项安全规范升级**，同时直接产出可用于 `apps/web/public/art/` 的清晰像素素材：

1. **像素精灵切图脚本（落盘至 `apps/web/public/art/`）**：
   - 直接复用 [dispatcher-walk-aligned.png](file:///e:/学校/毕设/叉车调度游戏/public/art/dispatcher-walk-aligned.png)（主角 4 向 6 帧行走）与 [forklift.png](file:///e:/学校/毕设/叉车调度游戏/public/art/forklift.png)（A 仓自备叉车）；
   - 从已审核通过的设定图 [park_assets_sheet_1795935771085.jpg](assets/park_assets_sheet_1795935771085.jpg) 自动化精准去底切出透明 PNG：3 位 B 仓老板（`boss-rational.png`、`boss-reciprocal.png`、`boss-opportunistic.png`）、6 种 SKU 货箱（`sku-drink.png` .. `sku-appliance.png`）、橙红外租叉车（`forklift-rental.png`）、紫灰 B 仓叉车（`forklift-neighbor.png`）、厢式卡车（`truck.png`）与 4 种像素情绪/求援气泡。
2. **底图安全合规改造（解决全部 5 处不合规点）**：
   - 以已认可的 [park_world_base_1795935767684.jpg](assets/park_world_base_1795935767684.jpg) 为基础建筑风格，结合像素化安全图层叠加（及配额允许时重绘校验）确保全部 5 处安全硬规范落地：
     1. **人车分流与办公防撞**：A/B 仓办公区加装低矮隔离墙+玻璃窗与黄黑防撞护栏；库内地面补全白色人行安全通道、黄色虚线叉车作业带、叉车位两侧黄黑防撞柱（Bollards）与 `5 km/h` 限速牌；
     2. **消防与应急逃生**：A 仓门洞、C 区重型架端头、B 仓通道口安装红色像素干粉灭火器、墙面消火栓标识与绿色 `EXIT` 安全出口指示牌；
     3. **月台净空与规范泊车**：绿框装卸坡道保持 100% 净空，紧邻旁侧划出独立黄框托盘暂存区放置待上架货箱；早晚卡车改为**端正倒泊对准月台 + 前轮黄色防溜车轮挡 + 安全锥筒**；
     4. **五距规范与冷库升级**：最外侧货架留出墙距安全检查边线；C 区重型架加黄黑立柱防撞护脚；B 区冷藏区顶部加工业冷库电子温湿度数显牌（`2°C / 60%`）与透明 PVC 防冷气软帘；
     5. **步行院落安全分隔 + B 仓协商窗改到院内左侧**：公共院子与底部卡车路之间加设护栏、斑马线入口与入口道闸/减速带；院子与 B 仓的纵向分界升级为通透矮木围栏，**B 仓条纹雨棚协商窗朝左直接开进公共院子步行区**（彻底远离底部卡车行车线），并修正 B 仓右侧第 2 车位画布留白。

---

## 五、阶段四：`apps/web` 像素园区与互动浮窗重构

### 5.1 北京时间（UTC+8）实时白昼/黑夜光影系统

- 新增 `apps/web/src/scene/beijingLighting.ts`：
  - 纯函数 `getBeijingLightingMode(now = new Date()): 'day' | 'night'`，通过 `Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', hour: 'numeric', hour12: false })` 精确取北京时间小时数：`06:00–17:59` 为 **`day`（白昼）**，`18:00–05:59` 为 **`night`（黑夜）**；
  - 组件挂载时立即生效并每 60 秒自动校准（完全不触碰 `packages/game-core`，不破坏确定性）。
- **两套视觉效果**：
  - **白昼（`day`）**：明朗阳光庭院、高通透度像素细节；
  - **黑夜（`night`）**：星露谷式深蓝靛青夜幕遮罩（`mix-blend-mode: multiply`）+ 独立自发光像素灯效层（A/B 仓办公桌暖黄台灯光晕、吊灯光锥、橙色外租亭门廊暖光、B 区冷库冰蓝冷光、绿色 `EXIT` 应急指示灯微光、院子温馨路灯）。

### 5.2 可自由走动的像素园区场景（`apps/web/src/scene/`）

- `parkWorld.ts`：逻辑世界坐标（`1680 × 940`）、静态碰撞体（办公隔离墙、货架区、矮围栏、护栏、月台门框）、动态叉车/卡车碰撞体、6 大交互站点坐标、网格 BFS + string-pulling 自动寻路与相机平滑跟随（参考并精简自 V1 [world.ts](file:///e:/学校/毕设/叉车调度游戏/src/world.ts)）。
- `ParkScene.tsx`：全屏 `100dvh` 渲染：
  - 6 帧 4 向主角行走、WASD/方向键/点击地面或站点自动寻路走近、靠近按 `E` 交互、触屏虚拟摇杆；
  - **动态数据驱动实体层**：
    - A 仓 24 格货架缩略货箱实时渲染（有货显箱、临期 1 天柔和呼吸红标）；
    - A 仓独立黄框暂存区实时堆放待上架托盘货箱；
    - A 仓 2 台自备叉车（按今日已用运力格数区分停泊车位 vs 作业区）+ 外租叉车入场；
    - **矮围栏后 B 仓实景**：仅调用 `getNeighborObservation(state)` 渲染 B 仓剩余闲置叉车（0/1/2 台停在黄色车位）、B 仓三区货架堆满度、B 仓老板像素立绘（按性格加载）与头顶表情/求助气泡；
    - 早间送货卡车与傍晚提货卡车端正倒泊配防溜车轮挡；
  - **极简像素 HUD**：仅保留顶部紧凑信息栏（第 X 天 · 星期几/周末高峰徽标 · 当前时段 · 现金 · 今日运力格 · 北京时间昼/夜图标）+ 底部靠近提示 `[E] 站点交互`，绝不塞满屏幕报表。

### 5.3 五大站点轻量化像素浮窗（主路径 + 原有功能零丢失）

| 站点浮窗组件                                         | 主路径核心交互                                                                                                                                                                                                                                                                                                                 | 保留的原有扩展功能                                                                                                                                                                                     |
| :--------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`DockShelfModal.tsx`**（月台 & A/B/C 货架）        | ① 早间月台暂存列表 + **【一键快捷理货】**按钮；<br>② 白天老单/急单列表 → **手动点格配货**，提供**【FIFO 推荐高亮】开关**（标亮建议货位，仍由玩家点击确认），实时显示 Return Routing 路径红线、步数、拣货费、FIFO 警告与本单运力格。                                                                                            | 随时切换完整 **24 格 A/B/C 三区手动上架模式**（拆分数量、重型硬约束、冷库/错放预警、单步路径预览），复用现有 [Warehouse.tsx](file:///e:/学校/毕设/Store/storage/apps/web/src/Warehouse.tsx) 全部能力。 |
| **`BulletinModal.tsx`**（急单公告板）                | 上午展示当日急单（品项、运力格、客户封顶价）与**拆项自算报价单**（玩家自行核算并填写「货品报价」+「发运与服务报价」，自动相加成密封总报价，或放弃不抢），提交后当场揭晓双方报价与归属。                                                                                                                                        | 下方/切页展示完整 **6 SKU 明日行情趋势牌**（进价、应急价、收购价与涨平跌趋势）。                                                                                                                       |
| **`RentalMarketModal.tsx`**（门口外租亭 & 自由市集） | ① 白天保底 **¥100 租 1 台公共外租车（+2 格运力）**；<br>② 应急现买现货（`BUY_SPOT`，即刻到暂存区）。                                                                                                                                                                                                                           | 切页完整保留原 **自由市场出货（`SELL_TO_MARKET`）** 手动选格拣货卖给市场（临期止损、腾黄金货位、行情套利）。                                                                                           |
| **`NeighborModal.tsx`**（B 仓协商窗）                | 展示 B 仓老板像素立绘、好感神态、跨日往来记忆条；提供 4 项双向协商：<br>① 向 B 仓借闲车 ② 向 B 仓买余货 ③ 低价匀出剩 1 天鲜货 ④ **回应 B 仓主动求助（由你开价借车/卖货）**。                                                                                                                                                   | 展示本局对手沟通记录与合作省下的累计金额。                                                                                                                                                             |
| **`OfficeDeskModal.tsx`**（A 仓办公桌）              | ① 早间/白天查看今日老单、运力占用与安全规范状态；<br>② 白天点击**【傍晚发车结账】**触发闸门 2，自动弹出当日完整流水账（老单、急单、自由市场、叉车作业/闲置/外租、邻仓往来、搬运/仓储/滞留、违约与过期损耗）；<br>③ 晚间对照明日行情进行 **1~7 天提前期采购（`BUY_STANDARD`）**与查看在途队列，完成后点**【关门打烊进次日】**。 | 完整保留 **历史账本**、**14 天季报 / 28 天双季滚动五维课程成绩单（含同 Seed 基准 AI 对照线与 JSON 实验报告导出）**、本地自动存档与 JSON 导入导出、新开一局（可选 B 仓性格 / 输入自定义 Seed）。        |

### 5.4 存档持久化升级（`apps/web/src/persistence/`）

- 保留现有 `LocalStorageAdapter`（v1 单仓存档，原有 `storageAdapter.test.ts` 保持全绿）；
- 新增 `ParkStorageAdapter`（`formatVersion: 2`，独立 key `storage.park.v2`），对 `park` 全部字段与新 `GameAction` 做严格 JSON 边界校验，并配套完整单元测试。

---

## 六、阶段五：验证与验收清单

开发完成后必须全部实跑并确认通过：

1. **静态与单元验证**：
   - `npm run typecheck`、`npm test`、`npm run build`、`npm run format:check` 全部退出码 0；
   - 原有 4 套 `game-core` 单测 + `storageAdapter.test.ts` **零修改全绿**；
   - 新增园区核心单测全绿：方案 B1 运力格与手算利润、超载硬拒绝、拆项暗标开标与流拍、3 种性格定价与跨日记仇/拒借/求助、周内波峰、28 天五维评分与基准 AI 确定性重放、`beijingLighting` 白昼/黑夜边界时间测试（05:59→night、06:00→day、17:59→day、18:00→night）、`ParkStorageAdapter` 严格边界测试。
2. **真机浏览器全流程走查**：
   - 启动本地开发服务器，在桌面端（`1440×900`）与投影仪/窄屏（`1366×768`）实际试玩：走动与寻路碰撞、安全标识可见性、北京时间昼/夜效果、早间快捷理货与手动上架、隔矮围栏观察 B 仓、上午拆项暗标、白天手动配货 + FIFO 推荐高亮 + 敲 B 仓窗双向协商 + 外租亭租车/自由市场、傍晚结账弹流水 + 晚间订货打烊 + 季评与存档导入导出。

---

> 请审阅以上修改方案。如果你认可，点击 **Proceed / 回复确认**，我立即按阶段一 → 阶段五顺序开始落地开发！
