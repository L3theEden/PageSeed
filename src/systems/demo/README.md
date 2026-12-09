# demo（内置参考靶场 / L1-Ref）

本目录是 PageSeed 用于**引擎回归验证与本地演示**的参考系统适配，对应本地靶场服务 [demo/server.ts](../../../demo/server.ts)。

- **模块分层示例**：
  - [profile](modules/profile/README.md)：基础主表与敏感字段示例
  - [delivery](modules/delivery/README.md)：国家/城市联动（`fillEffects`）与前置依赖示例
  - [order](modules/order/README.md)：动态明细行（`items`）、校验告警扫描、高亮定位与完整 `seed` 读回参考实现
- **使用边界**：请勿将真实业务系统的字段、环境配置或测试用例写入 `demo`。真实接入流程见 [内部系统接入与 Agent 极速适配指南](../../../docs/internal-adapter.md)。
