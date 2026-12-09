# Demo 系统适配

- `demo/server.ts` 提供档案、配送和订单页面。默认回环地址 `127.0.0.1:4173`，无需登录。用 `PAGESEED_DEMO_AUTH=1` 启动可选的登录演示。业务记录和模拟会话在进程重启时清空。
- 只读核验接口由本地 demo 实现，包含 `/api/profiles/<id>`、`/api/profiles?correlation_ref=<关联号>` 和 `/api/deliveries/<id>`。业务写入走可见表单，配送页前置为已存在的档案。
- 适配在 `modules/profile/`、`modules/delivery/` 和 `modules/order/`，Excel 示例在根目录 `data/`。控件等待与联动由页面模块处理，流程断言在 `tests/request-flow.spec.ts` 和 `tests/order.spec.ts`。
- 真实系统的 URL、字段、状态、权限和副作用需单独核查。使用根目录 `docs/internal-adapter.md` 的接入模板。
