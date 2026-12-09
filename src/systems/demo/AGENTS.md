# Demo 参考靶场约定（L1-Ref）

> [!NOTE]
> `demo/` 与 `src/systems/demo/` 是 PageSeed 的**内置参考靶场与引擎自测样板（L1-Ref）**，用于本地演示、功能体验和自动化回归测试，**不是真实业务系统**。接入内部业务系统时，请使用 `ps scaffold system <系统名>` 新建独立目录，不要修改或复用 `demo`。

- `demo/server.ts` 提供档案（`profile`）、配送（`delivery`）和订单（`order`）三个示例页面。默认回环地址 `127.0.0.1:4173`，无需登录。用 `PAGESEED_DEMO_AUTH=1` 启动可选的登录演示。业务记录和模拟会话在进程重启时清空。
- 只读核验接口由本地 demo 实现，包含 `/api/profiles/<id>`、`/api/profiles?correlation_ref=<关联号>`、`/api/deliveries/<id>` 和 `/api/orders` 等。业务写入走可见表单，配送页前置为已存在的档案。
- 三个模块分别示范不同复杂度：`profile`（基础主表）、`delivery`（级联下拉与 `fillEffects`）、`order`（完整规范参考：`urlPatterns`、`items` 动态明细、`sensitive` 脱敏、`fieldLocator`、`readValidationErrors` 与 `seed` 读回）。Excel 脱敏样例位于根目录 `data/`。
- 流程与专项断言位于 `tests/profile.spec.ts`、`tests/delivery.spec.ts`、`tests/order.spec.ts`、`tests/request-flow.spec.ts` 等。
- 接入真实系统时，URL、字段、状态、权限和副作用须按 [内部系统接入与 Agent 极速适配指南](../../../docs/internal-adapter.md) 单独核查。
