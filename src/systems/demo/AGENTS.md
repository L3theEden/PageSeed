# Demo 系统适配

- `demo/server.ts` 提供档案与配送页面。默认回环地址 `127.0.0.1:4173`，无需登录。持久化为服务进程内的数据，进程重启时清空。
- 只读核验接口由本地 demo 实现，包含 `/api/profiles/<id>`、`/api/profiles?correlation_ref=<关联号>` 和 `/api/deliveries/<id>`。业务写入走可见表单，配送页前置为已存在的档案。
- 档案和配送适配分别在 `modules/profile/` 和 `modules/delivery/`，Excel 示例在根目录 `data/`。控件自动等待与联动由页面模块处理，流程断言在 `tests/request-flow.spec.ts`。
- 真实系统的 URL、字段、状态、权限和副作用需单独核查。使用根目录 `docs/internal-adapter.md` 的接入模板。
