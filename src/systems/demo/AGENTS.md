# Demo 参考靶场约定（L1-Ref）

> [!NOTE]
> `demo/` 与 `src/systems/demo/` 是 PageSeed 的**内置参考靶场与引擎自测样板（L1-Ref）**，用于本地演示、功能体验和自动化回归测试，**不是真实业务系统**。接入内部业务系统时，请使用 `ps scaffold system <系统名>` 新建独立目录，不要修改或复用 `demo`。

- `demo/server.ts` 提供档案（`profile`）、配送（`delivery`）、订单（`order`）和多章节申报（`filing`）示例。默认回环地址 `127.0.0.1:4173`，无需登录。用 `PAGESEED_DEMO_AUTH=1` 可启用模拟登录与申报角色权限。业务记录和模拟会话在进程重启时清空。
- 只读核验接口由本地 demo 实现，包含 `/api/profiles/<id>`、`/api/profiles?correlation_ref=<关联号>`、`/api/deliveries/<id>` 和 `/api/orders` 等。业务写入走可见表单，配送页前置为已存在的档案。
- `profile` 示范基础主表，`delivery` 示范级联下拉与 `fillEffects`，`order` 示范旧版 `items` 明细与 `seed` 读回。`filing` 的四个模块分别处理创建、章节启用和两张章节页，另外覆盖条件校验、具名明细、同源 iframe 和跨角色场景。Excel 脱敏样例位于 `data/demo/`。
- 流程与专项断言位于 `tests/profile.spec.ts`、`tests/delivery.spec.ts`、`tests/order.spec.ts`、`tests/request-flow.spec.ts` 等。
- 接入真实系统时，URL、字段、状态、权限和副作用须按 [内部系统接入与 Agent 极速适配指南](../../../docs/internal-adapter.md) 单独核查。
