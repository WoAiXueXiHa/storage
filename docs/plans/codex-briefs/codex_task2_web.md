你是 `Store/storage` 项目的前端工程师。请先完整阅读 `AGENTS.md`、`docs/ARCHITECTURE.md`（尤其是第 3、4 节）以及 `packages/game-core/src/index.ts` 与 `packages/game-core/src/core/types.ts`，然后**仅修改 `apps/web/` 目录**（严禁改动 `packages/game-core/` 或任何 `vitest.config.ts` / `package.json`！）。

> 注意：你在受限沙箱里运行 `vitest` / `vite build` 可能会遇到 esbuild `spawn EPERM`——**严禁为了绕过沙箱去改 `vitest.config.ts`、`vite.config.ts` 或 `package.json`！** 请在沙箱内运行 `npm run typecheck --workspace=@storage/web` 验证 TypeScript 编译 0 错误；宿主督工会在你完成后直接运行真实 `npm test`、`npm run build` 和真机浏览器验收。

## 一、核心目标与架构红线（督工逐行审查 diff）

1. **严格遵守 `AGENTS.md`**：
   - `apps/web` **严禁**直接计算金额、保质期、拣选步数、暗标开标、叉车费用、谈判底线或直接修改 `GameState`；一切业务状态变更必须通过 `@storage/game-core` 的 `dispatchAction` 完成，一切只读查询（`previewPutaway`、`previewOutbound`、`recommendFifoPicks`、`getNeighborObservation`、`evaluatePerformance`、`calculateOrderWorkload`、`availableCapacitySlots`、`calculateFleetFees`、`marketSaleTrends`）全部从 `@storage/game-core` 调用。
   - **反过度防御**：禁止冗余 `try/catch`、无意义 `if (!state)` / `?? []`、禁止静默修正玩家输入的非法数值（把用户输入直接交给 `dispatchAction` 并清晰显示返回的错误码与提示）、禁止提前造无用抽象或隐藏作弊开关（不要添加“手动切换昼夜作弊按钮”！）。
   - **保留原有 `LocalStorageAdapter` 与 `storageAdapter.test.ts` 一行不改**；新增 `src/persistence/parkStorageAdapter.ts`（`formatVersion: 2`，独立 key `storage.park.v2`）并在 `src/persistence/__tests__/parkStorageAdapter.test.ts` 编写严格边界单测。

## 二、已就绪的像素美术素材（`apps/web/public/art/`，勿改动图片文件）

所有素材已准备完毕并放在 `apps/web/public/art/`（通过 `${import.meta.env.BASE_URL}art/<name>` 加载）：

- `park-world-safe.png`（**1420 × 768**，已含全部 5 项物流安全合规改造：工业冷库 PVC 软帘与温显、玻璃隔离办公区、白色人行道与 `5 km/h` 限速牌、灭火器与 `EXIT` 绿灯、独立黄框托盘暂存区、园区道闸与减速带、B 仓双车位与矮围栏协商窗）
- `dispatcher-walk-aligned.png`（600 × 448，4 行 6 列，单帧 100 × 112：第 0 行 down、第 1 行 left、第 2 行 right、第 3 行 up）
- `forklift.png`（A 仓自备青黄叉车）、`forklift-rental.png`（门口橙红外租叉车）、`forklift-neighbor.png`（B 仓紫灰叉车）
- `boss-rational.png`（老陈）、`boss-reciprocal.png`（林叔）、`boss-opportunistic.png`（周老板）
- `sku-drink.png`、`sku-snack.png`、`sku-milk.png`、`sku-cherry.png`、`sku-oil.png`、`sku-appliance.png`
- `truck.png`（早晚送/提货厢式卡车）、`wheel-chock-cone.png`（黄色防溜车轮挡 + 安全锥筒）
- `bubble-happy.png`、`bubble-neutral.png`、`bubble-angry.png`、`bubble-help.png`

## 三、北京时间（UTC+8）白昼 / 黑夜实时光影（`src/scene/beijingLighting.ts`）

- 编写纯函数 `getBeijingHour(now: Date = new Date()): number` 与 `getBeijingLightingMode(now: Date = new Date()): 'day' | 'night'`：
  - 使用 `Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', hour: 'numeric', hour12: false })` 读取北京时间小时（注意 midnight 可能返回 `24`，需 `% 24` 归一到 `0..23`）；
  - `6 <= hour && hour < 18` 返回 `'day'`（白昼），其余返回 `'night'`（黑夜）；
  - 前端每 60 秒刷新一次当前北京时间，**仅控制视觉渲染，严禁影响 `GameState`**；
  - 配套单元测试 `src/scene/__tests__/beijingLighting.test.ts`（验证 05:59→night、06:00→day、17:59→day、18:00→night、00:00→night 等精确边界）。
- 黑夜效果视觉要求（星露谷级温馨夜景）：
  - 在世界层之上叠加柔和深蓝靛青夜幕遮罩（`pointer-events: none`），同时在以下灯位叠加暖色/冷色像素光晕层（仅 `night` 显示）：
    - A 仓办公台灯 `(100, 355)` 暖黄光、B 仓办公台灯 `(1082, 265)` 暖黄光
    - B 区工业冷库 `(416, 175)` 淡青冷光
    - 公告板门灯 `(834, 96)` 与橙色外租亭门廊 `(822, 412)` 暖金光
    - B 仓协商窗台面 `(1112, 455)` 暖黄光
    - A/B 仓 `EXIT` 指示牌 `(706, 232)`、`(1192, 34)` 绿色荧光

## 四、俯视像素园区行走与实景渲染（`src/scene/parkWorld.ts` & `src/scene/ParkScene.tsx`）

参考 `叉车调度游戏` 的清爽沉浸体验：打开页面即是 `100dvh` 全屏像素小园区，**绝不在主画面堆叠满屏表格**！

### 4.1 精确世界坐标（基于 `park-world-safe.png` 的 `1420 × 768` 原生坐标系）

- `WORLD_WIDTH = 1420`, `WORLD_HEIGHT = 768`
- **默认出生点**：`{ x: 340, y: 336 }`（A 仓办公室东侧白色人行安全道上）
- **5 大物理交互站点（点击站点自动寻路走近并打开浮窗，靠近按 `E` 同样打开）**：
  1. `desk`（A 仓办公桌 — 老单 / 傍晚结账流水 / 晚间订货 / 季评与存档）：`{ x: 312, y: 340 }`
  2. `shelf`（A 仓货架与月台 — 早间快捷理货 / 24 格手动摆架 / 白天手动点格配货+FIFO高亮）：`{ x: 488, y: 334 }`
  3. `bulletin`（公共院子 · 急单公告板 — 上午拆项自算暗标 / 明日行情）：`{ x: 834, y: 230 }`
  4. `rental`（门口公共外租亭 & 自由市集 — 外租车 ¥100 / 应急现货 / 自由市场出售）：`{ x: 822, y: 536 }`
  5. `neighbor`（B 仓协商窗 — 双向借车/买货/匀鲜货/回应求助）：`{ x: 1098, y: 544 }`
- **可走动区域与碰撞体（确保以下动线 100% 丝滑不卡死，且禁止玩家越过矮围栏进入 B 仓或走到下方马路上）**：
  - A 仓内行走区：白色人行道与货架前横通道 `x: 292..648, y: 268..454`（避开办公区固体 `x: 0..290, y: 260..430`、货架区固体 `x: 0..666, y: 0..260`、独立暂存区 `x: 432..592, y: 382..444`、下月台 `x: 432..666, y: 462..768`、叉车位 `x: 30..390, y: 468..596`），向下也可沿 `x: 394..428` 走到车位旁观察；
  - A 仓东侧门洞：`x: 642..684, y: 312..356`（必须 100% 可通行，连接 A 仓人行道与公共院子！）；
  - 公共院子行走区：`x: 684..968, y: 208..336`（通往公告板）、左通道 `x: 684..734, y: 330..570`、下沿人行通道 `x: 684..1180, y: 540..576`（穿过护栏/木围栏上方人行带，直达橙色外租亭入口 `(822, 536)` 与 B 仓条纹雨棚协商窗前 `(1098, 544)`！注意底部马路 `y > 590` 和 B 仓院内 `x > 980 && y < 525` 为不可进入区，模拟矮围栏与安全护栏！）。
  - 网格 BFS + string-pulling 自动寻路（点击任意地面或站点均平滑走过去），WASD / 方向键流畅走动（60fps `requestAnimationFrame` + 轴分离碰撞滑墙 + 6 帧 4 向行走动画），支持移动端触控方向键。

### 4.2 数据驱动的实时园区实体（全凭肉眼可见！）

在世界层中按 `GameState` 实时渲染以下像素实体（全部 `image-rendering: pixelated`）：

1. **A 仓独立黄框暂存区 (`x: 436..588, y: 384..440`)**：按 `warehouses.player.staging` 画出对应 SKU 像素货箱（`sku-*.png`，缩小到 `36×34` 整齐码在托盘上，最多显 6 批 + 溢出角标），**绝不堆在绿色月台坡道上**！
2. **A 仓货架占用微缩可视化**：在 A 区常温 (`x: 38..244, y: 30..236`)、B 区冷库门口 (`x: 382..456, y: 224`)、C 区重型 (`x: 578..640, y: 40..236`) 映射 `warehouses.player.slots` 的实际占用数与临期剩 1 天脉冲红标。
3. **A 仓 2 台自备叉车 + 门口外租车**：
   - A 仓停泊车位 1 `(left: 66, top: 468)`、车位 2 `(left: 234, top: 468)`；
   - 按 `calculateFleetFees(park.fleets.player)` / `usedWorkloadSlots` + `lentToNeighbor` 实时移动：闲置停在黄色车位、作业驶入前横通道 `(340, 272)` / `(488, 272)`，借出给 B 仓则开到 B 仓区域；门口租的外租车 `forklift-rental.png` 显示在 A 仓作业带或外租亭口 `(768, 430)`！
4. **早晚规范泊车卡车 + 防溜车轮挡**：
   - `morning`（早班送货）和 `evening`（傍晚提货发车）在 A 仓月台前规范停靠 `truck.png`（`left: 416, top: 616`）并配 `wheel-chock-cone.png`（`left: 554, top: 718`）。
5. **矮围栏后 B 仓实景（严格只调用 `getNeighborObservation(state)`！）**：
   - B 仓 2 个黄色车位 `(1182, 304)`、`(1300, 304)` 按 `obs.idleForklifts`（0/1/2）实时渲染停泊的 `forklift-neighbor.png`（一眼看见隔壁剩几台闲车！）；
   - B 仓 3 排货架（`x: 1068..1400, y: 42..220`）按 `obs.rackFill.ambient/chilled/heavy` 的占用比例渲染对应像素货箱密度与临期警示；
   - B 仓玻璃办公室内 `(1064, 232)` 按性格渲染对应 B 仓老板像素立绘（`boss-rational.png` / `boss-reciprocal.png` / `boss-opportunistic.png`）；
   - B 仓协商窗上方 `(1128, 372)` 渲染像素情绪/求援气泡：有 `obs.activeRequest` 时高亮跳动 `bubble-help.png`，否则按 `obs.mood` 显示 `bubble-happy.png` / `bubble-neutral.png` / `bubble-angry.png`！
   - 当玩家靠近矮围栏附近（`x > 840`）时，底部/围栏边显示极轻量的观察小条（如“隔围栏目测：林叔有 1 台闲车 · 货架 8/24 格 · 挂出缺车求助”），不弹大窗、绝不泄露 B 仓现金。

### 4.3 极简像素风 HUD（延用 `叉车调度游戏` 深青底 + 烫金边美学）

- **顶部极简条**（绝不遮挡画面）：
  - 左：第 X 天（周几 + 周末波峰标）· 当前时段徽章（早间收货 / 上午暗标 / 白天发运 / 晚间订货）· 北京时间昼/夜小图标 · 现金余额 · 今日可用运力格（如 `4/4 格`）
  - 中：1 句极简当前主路径引导（如“早班货已卸在暂存区，去货架快捷理货或走去公告板看急单”）
  - 右：极简快捷按钮（`快捷回办公桌`、`28天季评/账本`、`操作说明`）
- **底部**：靠近站点时弹出 `[E] <站点名> 交互`，以及简洁单行操作回执 toast（成功/报错清晰展示 `error.code`）。

## 五、五大站点像素浮窗（主路径轻快 + 原有扩展功能 100% 保留）

所有弹窗采用统一深青木框像素游戏风格，按 `Esc` 或点关闭回到园区走动：

1. **`DockShelfModal`（A 仓货架与月台）**：
   - **早间/白天理货区**：展示月台暂存区批次列表，提供醒目的 **【一键快捷理货】** 按钮（派发 `QUICK_PUTAWAY`），同时保留原有**手动点选暂存批次 → 拆分数量 → 在完整 24 格 A/B/C 三区货架图上悬停预览路径/步数/警告并点击上架**的全部交互（复用并重构原有 [Warehouse.tsx](file:///e:/学校/毕设/Store/storage/apps/web/src/Warehouse.tsx) 的 24 格平面图与 SVG 路线渲染！）。
   - **白天出库配货区（默认先手动配货）**：展示当前未完成老单与中标急单（标明到期日、营收、违约金与**运力消耗 1 格 / 2 格**）；点选订单后，玩家在 24 格货架图上**手动点选货位配货**，实时查看 Return Routing 折线、步数、拣货费与 FIFO 警告；并提供一个独立的 **【显示 FIFO 推荐高亮】勾选/开关按钮**（开启后调用 `recommendFifoPicks(state, order)` 把建议货位加上金色边框/星标提示，仍由玩家亲手点选确认！）。确认后派发 `FULFILL_ORDER`。
2. **`BulletinModal`（公共院子 · 急单公告板）**：
   - 上午（`morning` / `bidding`）：展示今日急单的**品项清单、所需运力（2 格 = 1 台车）、客户封顶价**（**不提供系统参考成本小条**，让玩家自己算成本！）；提供**拆项报价输入**：① 货品报价（`goodsBid`）+ ② 发运与服务报价（`serviceBid`），自动展示合计密封总价，按钮【投出密封暗标】与【放弃不抢】；
   - 开标后（`dispatch` / `evening`）：展示今日开标回放（己方拆项报价 vs B 仓报价、中标方与成交价）；
   - 下方/切页始终展示 **6 种 SKU 明日行情趋势牌**（今日进价 + 明日进价涨跌箭头、应急现货价、市场收购价 + 明日收购涨跌箭头）。
3. **`RentalMarketModal`（门口公共外租亭 & 自由市集）**：
   - Tab 1 **公共外租车**：显示当前自备/外租/借入运力格，支持白天按保底 **¥100/台** 租公共外租叉车（`RENT_PUBLIC_FORKLIFT`）；
   - Tab 2 **门口应急现货**：白天按当日 `spotPrice` 现买现货（`BUY_SPOT`，即刻进入月台暂存区）；
   - Tab 3 **自由市场出货（扩展功能完整保留）**：接入 24 格货架手动点选货位按当日 `marketPrice` 卖给市场（`SELL_TO_MARKET`），实时预览步数、拣货费、FIFO 提醒与预计净额（用于临期清仓/腾位/套利）。
4. **`NeighborModal`（B 仓协商窗）**：
   - 顶部展示 B 仓老板像素立绘（老陈 / 林叔 / 周老板）、性格简签、当前神态与历史往来记忆列表（最近合作/被拒记录）；
   - 白天（`dispatch`）提供 4 个清晰页签/卡片：
     1. **向隔壁借车**（显示每项剩余轮次 `2 - rounds` 与上次还价，输入报价派发 `borrow_forklift`）；
     2. **向隔壁买余货**（选 SKU、数量、单价派发 `buy_stock`）；
     3. **低价匀出临期鲜货**（列出己方架上 `remainingDays === 1` 的鲜货货位，填数量与单价派发 `sell_expiring`）；
     4. **回应 B 仓求助**（当 `activeRequest` 存在时高亮置顶：展示他缺 1 台车还是缺某 SKU 几件，借车由玩家开整笔租金价，卖货由玩家选己方货位配齐并开整笔总价，派发 `RESPOND_NEIGHBOR_REQUEST`，亦可拒绝）；
   - 非 `dispatch` 阶段进入时友好提示“等上午急单开标后再来敲窗谈合作”，并仍可查看历史往来记忆。
5. **`OfficeDeskModal`（A 仓办公桌）**：
   - Tab 1 **今日工单与结账**（主路径）：查看老单/急单进度与叉车成本预估；在 `dispatch` 阶段提供醒目按钮 **【傍晚发车结账】**（派发 `SETTLE_EVENING`，自动切至当日流水账视图）；在 `evening` 阶段置顶展示**当日完整流水账**（老单/急单/自由市场营收、叉车作业/闲置/外租费、邻仓借车与匀货往来、上架/拣货/房租/冷库/重型/滞留费、违约金、过期损耗、安全合规提示、期末现金与期末净资产）以及 **【关门打烊，进入第 X+1 天】** 按钮（派发 `SLEEP_NEXT_DAY`）；
   - Tab 2 **提前期订货（晚间主窗口 + 在途日历）**：完整保留 6 种 SKU 的 **1~7 天提前期标准采购**（`BUY_STANDARD`，附明日进价趋势箭头）与按到货日排序的在途采购队列；
   - Tab 3 **历史账本 & 28 天双季五维成绩单**：完整保留逐日历史流水展开；展示已生成的 14 天季报与 28 天双季滚动五维成绩单（或提供【查看当前阶段五维评估】调用 `evaluatePerformance` 展示净资产盈利 35%、履约服务 20%、储位效率 15%、库存养护 15%、运力协同 15% 与同 Seed 基准 AI 对比值，并支持导出实验 JSON）；
   - Tab 4 **存档与新开一局**：支持导出/导入 JSON 存档（`ParkStorageAdapter`），以及新开一局弹窗——允许玩家选择 **B 仓对手性格（林叔重人情 / 老陈只算账 / 周老板趁火打劫）** 与可选自定义 **Seed（方便同种子人–机对照实验）**！

## 六、持久化与单元测试

- 保留 `src/persistence/storageAdapter.ts` 和 `src/persistence/__tests__/storageAdapter.test.ts` 不动；
- 新增 `src/persistence/parkStorageAdapter.ts`（`formatVersion: 2`，key `'storage.park.v2'`，对 `SaveFileV2` 中 `state.park`、双仓 `warehouses`、全部新 `GameAction` 做严格 schema 边界校验，拒绝版本错误/残缺字段/非法动作且不覆盖旧档）；
- 新增 `src/persistence/__tests__/parkStorageAdapter.test.ts` 与 `src/scene/__tests__/beijingLighting.test.ts`、`src/scene/__tests__/parkWorld.test.ts`（测试门洞通行、矮围栏不可跨越、点击寻路到达 5 大站点）。

## 完成前必须自验

运行 `npm run typecheck --workspace=@storage/web` 与 `npm run format:check`（如有格式差异请运行 `npm run format`）确保 0 错误；严禁修改 `packages/game-core/`、`vitest.config.ts`、`package.json`。完成后汇报修改文件清单与关键设计。
