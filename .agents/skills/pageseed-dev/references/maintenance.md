# 执行、恢复与回归检查单

| 变更 | 先看 | 定向回归（tests 下的 spec.ts） |
| --- | --- | --- |
| 参数与显式注册 | cli/target、route、attach、origin-guard、last-run | hash-route、v11-safety-routing、scaffold |
| 字段形态与条件 | workbook、template、capture、xlsx-append，复用 detailSchemas | workbook-conditional-details、template、capture |
| 局部填写 | fill-selection、fill-loop、highlight、recovery | workbook-details-fill、browser-attach、v11-ux |
| 创建与交接 | run、session-lifecycle、scenario、cli/execution、ledger | seed-lifecycle、scenario、clipboard-cli、phase-cli |
| 发送保护与验收 | checkpoint、material、verification、redact | checkpoint、recovery-flow、verification、run-redaction |
| 适配入口 | core/index、scaffold、capabilities、技能示例 | capabilities、scaffold、skills |

页面控件、授权动作、业务键与公式归适配层。数据变化改工作簿，部署变化改本机配置，流程预期改场景及业务断言。跨系统复用前用两个页面验证。多系统测试显式指定系统，不改使用者默认设置。

## 从输入追踪到交接

1. 应用覆写和模式校验。`assertSeedInput` 只检查静态必填，`assertCaseValid(row, schema, 'seed')` 同时检查条件。模块必须实现 `seed` 才能使用 `prepareSeed`。预检只读，预览不建会话、占用或意图。
2. 真实执行先建托管会话。需要拦截时用 `isolated: true`，禁止 Service Worker 和共享降级。`beforeOpen` 先核验身份与原记录，返回三态结果时短路新建。授权后执行 open、assertReady、fill、beforeSubmit、seed。拿到准备对象后各出口都由 finally 调用 dispose。
3. 提交意图与回执分开持久化。中断后先看私有检查点，核对原始时区、输入、材料、账号、目标和动作上限。未决只读核对，查无、延迟、多条、矛盾均停止。单机保护不能替代服务端幂等。见[本地故障样例](../../../../tests/support/recoverable-profile.ts)。
4. `created` 保留真实编号。验收失败退出 1，禁复制、清理和后续步骤。无验收位的旧模块仅证明创建。`unknown` 退出 2，禁止重发。`fill --scenario` 禁止 Seed，场景逐步等待并按角色隔离。
5. 检查日志、错误、台账、浮层、恢复建议、跨步参数和分享包。私人值在报告内用稳定别名，仅明确允许的计数可公开。截图、trace 单独人工审查。

## 独立校验示例

两个启用行数量为 2 和 3，停用行数量为 8。用有效原始行推导预期值。下列读回故意混入停用数量，`verifyReadback` 应给出 FAIL。缺少原始依据时必须为 INCOMPLETE。对照与报告共享同一结论，禁止从实际值反填预期。

```json
[
  { "field": "count", "basis": "aggregate", "source": "persisted", "applicability": "applicable", "publicCount": true, "expected": 2, "actual": 2 },
  { "field": "total", "basis": "aggregate", "source": "persisted", "applicability": "applicable", "publicCount": true, "expected": 5, "actual": 13 },
  { "field": "items.quantity", "lineNo": 3, "basis": "workbook", "source": "persisted", "applicability": "disabled" }
]
```
