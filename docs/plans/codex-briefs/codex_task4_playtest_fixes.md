你是 `Store/storage` 项目的前端与仿真工程师。请先阅读 `AGENTS.md` 与 `docs/ARCHITECTURE.md`，然后**仅修改 `apps/web/src/` 目录**（严禁改动 `packages/game-core/`、图片资源、`vitest.config.ts`、`vite.config.ts` 或 `package.json`！）。

本次根据真人实机试玩截图与 F12 控制台反馈，一次性修复以下 **6 项客户端 Bug/体验问题 + 配套测试**：

---

### 1. 修复 F12 React 重复 key 报错（`apps/web/src/scene/ParkEntities.tsx`）

- 问题：当某货位发生部分出库拣货（扣减后仍有余量，即 `fx?.kind === 'removed'` 与 `batch !== null` 同时成立）时，同一 `<button>` 下的 `<i key={fx.fxSeq} className="slot-removal-flash" />` 与 `<div key={fx?.fxSeq} className="slot-crate-wrap">` 拿到相同的数字 `fx.fxSeq`，触发 `Encountered two children with the same key`。
- 修复：
  - `<i key={'rm-' + fx.fxSeq} className="slot-removal-flash" aria-hidden="true" />`
  - `<div key={'crate-' + (fx?.kind === 'added' ? fx.fxSeq : 0)} className="slot-crate-wrap">`（避免部分拣货时无谓重建 `slot-crate-wrap` DOM，同时杜绝 key 冲突）。

---

### 2. 修复按方向键/WASD 无法移动（`apps/web/src/scene/ParkScene.tsx`、`apps/web/src/App.tsx`）

- 问题 1：`ParkScene.tsx` 中 `const movementLocked = overlay !== null;` 在右侧非模态工单夹板（`overlay === 'dispatch'`）打开时，把方向键、WASD、点击地面与点击外租亭/B 仓站点全部锁死。
- 问题 2：`keydown`/`keyup` 只读取 `e.key`，中文输入法下 `WASD` 的 `e.key` 变为 `'Process'` 导致失灵。
- 修复：
  - `ParkSceneProps` 新增 `onDismissDispatch: () => void`（`App.tsx` 传入 `() => setOverlay(null)`）。
  - 区分模态锁：`const modalLocked = overlay !== null && overlay !== 'dispatch';`（用 `modalLocked` 作为 `useEffect` 依赖，避免 `dispatch <-> null` 切换时重启循环清空按键）。
  - 键盘方向解析优先匹配物理 `e.code`（`KeyW/ArrowUp → ArrowUp`、`KeyS/ArrowDown → ArrowDown`、`KeyA/ArrowLeft → ArrowLeft`、`KeyD/ArrowRight → ArrowRight`），再回退 `e.key`，彻底兼容中文输入法。
  - 当 `overlay === 'dispatch'` 且不在 `isTypingTarget(e.target)` 时：
    - 玩家一旦按下方向键或 WASD，立即调用 `latestRef.current.onDismissDispatch()` 自动收起右侧夹板并立刻开始移动；
    - 玩家点击空白地面或点击园区站点（外租亭、B 仓协商窗、办公桌、公告板等）时，立即调用 `onDismissDispatch()` 并走过去（点击实景货位 `world-slot` 仍 `e.stopPropagation()` 照常加入拣货路线，不收起夹板）。
  - 点击空白地面移动时，若 `document.activeElement` 是输入控件则主动 `blur()`，防止焦点滞留在数量输入框拦截方向键。

---

### 3. 修复动态叉车贴近角色后脱困卡死（`apps/web/src/scene/parkWorld.ts`、`apps/web/src/scene/__tests__/parkWorld.test.ts`）

- 问题：`canStep(p, q, obstacles)` 当角色起点 `p` 已落在动态车辆碰撞盒内（`!isWalkable(p, obstacles)`）而目标 `q` 已走出障碍外（`isWalkable(q, obstacles)`）时，会走第 242 行 `return canWalkBetween(p, q, obstacles)`——因为起点 `p` 还在膨胀障碍盒内导致 `canWalkBetween` 返回 `false`，把角色粘死在障碍边缘走不出去。
- 修复：在 `canStep` 中，当 `isWalkable(q, obstacles)` 为真且 `!isWalkable(p, obstacles)` 且 `!hitsStaticPallet(p)` 时，改为校验静态通道连通 `canWalkBetween(p, q, [])`，直接放行脱困！
- 在 `parkWorld.test.ts` 新增回归测试：角色恰好位于动态叉车碰撞盒内部时，调用 `moveWithSliding` 向外走能连续跨出障碍盒进入可行走区域，不再卡死。

---

### 4. 叉车当日剩余班次 / 「今日满班」视觉标识 + 工单夹板运力缺口提示（`apps/web/src/scene/ParkEntities.tsx`、`apps/web/src/scene/ParkScene.tsx`、`apps/web/src/stations/DispatchClipboard.tsx`、`apps/web/src/style.css`）

- 问题：A 仓 2 台自备叉车每日合计 4 格运力用满后（右上角 `运力 0/4 格`），两台车跑完动画停回左下角黄色停车框，外观与未出车的闲车毫无区别，导致玩家误以为“明明有两台闲车却报剩余叉车班次不足”。
- 修复（严格只读消费 `@storage/game-core` 的 `PARK_ECONOMY.slotsPerForklift`、`availableCapacitySlots`、`calculateOrderWorkload`，不新增业务计算逻辑）：
  - 在 `FleetSprites` 中传入 `fleet: ParkGame['park']['fleets']['player']` 与 `phase: ParkGame['park']['phase']`；
  - 对在场非借出的每台车（按 `owned` 优先再 `rental`/`borrowed` 顺序）按 `fleet.usedWorkloadSlots` 顺序扣除每台 `2` 格班次，得出该车当日剩余格数 `rem ∈ {0, 1, 2}`：
    - 当 `rem === 0` 且处于 `IDLE`（已满班收班停在车位）：给车体加 `.shift-exhausted` 类（微降饱和度与亮度），并在车顶/车底显示清晰徽标「今日满班」（仅在不处于 `WAITING_TRAFFIC` 时显示，避免重叠）；
    - 当 `phase === 'dispatch'` 且 `rem > 0` 且 `fleet.usedWorkloadSlots > 0`（或始终在 `dispatch` 阶段）：在 `IDLE` 车上显示简洁班次徽标如 `余2格` / `余1格`（`.forklift-shift-badge`），让玩家一眼看懂哪台车还能派、哪台车今天已跑满。
  - 在 `DispatchClipboard.tsx`：
    - 计算 `cap = availableCapacitySlots(fleet)`、`remainingSlots = cap - fleet.usedWorkloadSlots` 与当前订单所需 `orderWorkload`；
    - 当 `mode === 'order'` 且 `selectedOrder` 存在且 `remainingSlots < orderWorkload` 时：
      - 在订单卡片/预览区显示清晰红色/琥珀提示：「今日叉车运力不足（本单需 {orderWorkload} 格，当前剩余 {remainingSlots}/{cap} 格）—— 自备车今日班次已满，请先前往【外租亭】租车或向【B 仓协商窗】借车」；
      - 「派叉车发运」按钮禁用并显示「运力不足 · 请先租车或借车」（`game-core` 内核的 `ERR_INSUFFICIENT_CAPACITY` 校验保持原样不动）。

---

### 5. 优化巴氏鲜奶等临期鲜货的红色预警角标（`apps/web/src/scene/ParkEntities.tsx`、`apps/web/src/style.css`）

- 问题：`×1 1天!` 挤在同一个红底小胶囊里，易误读成“×11天”且无悬停说明。
- 修复：
  - 右下角 `.slot-qty-badge` 只展示干净的数量 `×{batch.quantity}`（临期时仅保留醒目红边/底色，不再拼接 `1天!`）；
  - 当 `isExpiring`（`batch.remainingDays === 1`）时，在货格底部上方/中上偏下安全位置单独渲染小标签 `<span className="slot-expiry-tag">临期·1天</span>`（避免遮挡左上 `拣×N` 与右上 `★`）；
  - 给货位 `<button className="world-slot">` 添加直观的 `title` 悬停提示（例：`B-1-01 · 巴氏鲜奶 ×1 · ⚠ 保质期仅剩 1 天，今晚过夜将报废，建议优先出库或匀给 B 仓`；非临期显示商品名、数量与剩余保质期）。

---

### 6. 外租亭展示车与 `BAY_TEMP_1` 居中对齐（`apps/web/src/scene/fleetTraffic.ts`、`apps/web/src/scene/__tests__/fleetTraffic.test.ts`）

- 问题：`BAY_TEMP_1` 当前 `x = 786` 偏左约 `34px`，后轮压在了橙色外租亭左侧门柱上。
- 修复：将 `BAY_TEMP_1` 调整为 `point(820, 468)`（正好居中停在橙色门廊地垫中央，且与 `KIOSK_QUEUE_BAY (822, 546)` 距离 `78px >= MIN_VEHICLE_SEP (76px)`，往东门洞路径 `(820, 468) → (706, 468) → (706, 334)` 依然严格正交）。

---

### 验收自检

完成后请在 `Store/storage` 执行：

1. `npm run typecheck --workspace=@storage/web`（0 错误）；
2. 确认所有改动文件严格位于 `apps/web/src/` 且符合 Prettier 格式规范；
3. 汇报改动清单。
