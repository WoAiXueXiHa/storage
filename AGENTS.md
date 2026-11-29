# 仓储经营与多智能体博弈系统（storage）研发约定

本文件约束本仓库所有开发代理（包括 Codex）与人工提交。凡涉及业务口径、架构边界或代码质量，以本文件与 `docs/ARCHITECTURE.md` 为准。

## 1. 单一事实来源

- 业务规则、货架拓扑、SKU 参数、经济公式与同步协议见 `docs/ARCHITECTURE.md`。
- 迭代范围与验收清单见 `docs/ROADMAP.md`。
- 如需调整业务规则，先改 `docs/ARCHITECTURE.md`，再改代码；禁止在代码里偷偷塞入文档未定义的“兼容逻辑”或“默认补丁”。

## 2. 反过度防御编程红线（硬约束）

1. **禁止静默吞错或悄悄“修正”非法操作**：
   - 例如：把重型货放入常温/冷藏架、超容量上架、扣减不存在的批次、现金不足采购、重复提交已完成的订单——必须直接返回明确的错误码（`ActionResult.ok = false, error.code`），状态保持不变。
   - 严禁把非法参数悄悄 clamp、自动改放别的货架或返回“假成功”。
2. **禁止多余的防御性样板代码**：
   - TypeScript 已保证的内部类型，不在每个纯函数里写层层 `try/catch`、`if (!state) return`、冗余 `?? []` 或无意义的 fallback。
   - 只在明确的外部边界（如读本地存档反序列化、解析外部 JSON/HTTP 请求）做一次严格校验。
3. **禁止过度抽象与提前造空壳**：
   - 当前里程碑不需要的框架、工厂类、通用事件总线、空实现适配器，一律不写。
   - 需要为未来预留的扩展口，按 `docs/ARCHITECTURE.md` 指定位置留最小清晰接口即可。
4. **禁止范围外修改**：
   - 每次只完成当前任务单规定的模块，不顺手重写不相关文件，不擅自加未约定的玩法开关或隐藏作弊按钮。

## 3. 架构硬边界

- `packages/game-core` **严禁**依赖 React、DOM、浏览器 API（`window`/`localStorage`）或 Node 专属 I/O，必须保持前后端同构、纯函数、确定性（所有随机性只能经由 `rng.ts` 的 seeded PRNG 产生）。
- `apps/web` **严禁**直接计算金额、保质期、路径步数或直接修改 `GameState`；一切业务状态变更必须通过派发标准 `GameAction` 给 `packages/game-core` 的 `dispatchAction` 完成。
- 仓库状态始终按 `warehouses: Record<WarehouseId, WarehouseState>` 组织，禁止把玩家仓库字段铺平到 `GameState` 顶层。

## 4. 验证与提交纪律

- 核心规则改动必须配套 Vitest 单元测试，覆盖正常路径、手算算例与非法操作错误码。
- 每次核心里程碑完成前必须实跑 `npm run typecheck`、`npm test`、`npm run build` 且全部退出码为 0。
- 提交信息采用 Conventional Commits：`docs:`、`chore:`、`feat(core):`、`feat(web):`、`fix(core):`、`test:`。
