# demo（内置参考靶场 / L1-Ref）

本目录是 PageSeed 用于**引擎回归验证与本地演示**的参考系统适配，对应本地靶场服务 [demo/server.ts](../../../demo/server.ts)。

- **模块分层示例**：
  - [profile](modules/profile/README.md)：基础主表与敏感字段示例
  - [delivery](modules/delivery/README.md)：国家/城市联动（`fillEffects`）与前置依赖示例
  - [order](modules/order/README.md)：动态明细行（`items`）、校验告警扫描、高亮定位与完整 `seed` 读回参考实现
  - [filing-create](modules/filing-create/README.md)、[filing-admin](modules/filing-admin/README.md)、[filing-section-a](modules/filing-section-a/README.md)、[filing-section-b](modules/filing-section-b/README.md)：多章节申报，包含条件题、两张具名明细表、同源 iframe 与角色隔离
- **使用边界**：请勿将真实业务系统的字段、环境配置或测试用例写入 `demo`。真实接入流程见 [内部系统接入与 Agent 极速适配指南](../../../docs/internal-adapter.md)。

## 本地多章节申报

启动 `npm run demo` 后，在另一个终端用样例工作簿运行场景。

```bash
npm run ps -- seed --scenario filing-flow --dry-run --json
npm run ps -- seed --scenario filing-flow --param sections=a --json
npm run ps -- seed --scenario filing-flow --param sections=a,b --param mode=fill-last
```

首条命令离线验证创建用例。第二条创建申报并按管理步骤读回的启用章节填写、保存。第三条创建申报、启用 A 和 B、保存 A，随后把填好的 B 页交给人核对。要为已有记录只填不保存，可运行 `npm run ps -- fill --scenario filing-flow --param filing_id=FLG-0001 --param sections=a`。将 ID 和章节替换为本地实际记录。只填写时按 `sections` 选择已启用章节。

用 `PAGESEED_DEMO_AUTH=1 PAGESEED_DEMO_PORT=4174 npm run demo` 可体验模拟角色权限。为 `admin`、`dept-a`、`dept-b` 分别配置本地环境，`baseUrl` 指向该端口，并配置 `loginUrl` 为 `/login`、`loginCheckUrl` 为 `/profile/new`、`loginDetection.urlPrefix` 为 `/login`。分别执行 `ps login --env <环境名>` 并在登录页选择对应角色。运行场景时用 `--env` 选择创建和默认环境，用 `--param admin-env=…`、`--param section-a-env=…` 和 `--param section-b-env=…` 指定各步骤环境。
