# 内置模块能力与本地验证

在仓库根目录运行 `node tests/support/module-matrix.ts` 可重新生成本页。脚本只列出 demo 的显式注册，日常用 `npm run ps -- list --system demo --json` 查看本机声明。

## 注册与模板

| 模块 | 版本 | 默认工作簿 | 明细 | 路径选路 | 参数约束 | 联动声明 |
| --- | --- | --- | --- | --- | --- | --- |
| profile | 1 | [data/demo/profile.xlsx](../../../data/demo/profile.xlsx) | 不适用 | [本地已测](../../../tests/capabilities.spec.ts) | 不适用 | 不适用 |
| delivery | 1 | [data/demo/delivery.xlsx](../../../data/demo/delivery.xlsx) | 不适用 | [本地已测](../../../tests/capabilities.spec.ts) | 不适用 | 已声明 |
| order | 1 | [data/demo/order.xlsx](../../../data/demo/order.xlsx) | items | [本地已测](../../../tests/capabilities.spec.ts) | 不适用 | 不适用 |
| filing-create | 1 | [data/demo/filing-create.xlsx](../../../data/demo/filing-create.xlsx) | 不适用 | [本地已测](../../../tests/capabilities.spec.ts) | 不适用 | 不适用 |
| filing-admin | 1 | [data/demo/filing-admin.xlsx](../../../data/demo/filing-admin.xlsx) | 不适用 | [本地已测](../../../tests/capabilities.spec.ts) | 不适用 | 不适用 |
| filing-section-a | 1 | [data/demo/filing-section-a.xlsx](../../../data/demo/filing-section-a.xlsx) | members、attachments | [本地已测](../../../tests/capabilities.spec.ts) | 不适用 | 已声明 |
| filing-section-b | 1 | [data/demo/filing-section-b.xlsx](../../../data/demo/filing-section-b.xlsx) | 不适用 | [本地已测](../../../tests/capabilities.spec.ts) | 不适用 | 已声明 |

已注册场景为 profile-delivery、filing-flow。模板版本、启用用例、逐条校验与选路由 [契约回归](../../../tests/capabilities.spec.ts) 核对。

## 行为证据

| 模块 | 填写 | 实值读回 | 采值 | 敏感保护 | 局部续填 | Seed 创建读回 | 创建前恢复 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| profile | [本地已测](../../../tests/request-flow.spec.ts) | [本地已测](../../../tests/request-flow.spec.ts) | [本地已测](../../../tests/capture.spec.ts) | 不适用 | [本地已测](../../../tests/v11-ux.spec.ts) | [本地已测](../../../tests/request-flow.spec.ts) | 不适用 |
| delivery | [本地已测](../../../tests/request-flow.spec.ts) | [本地已测](../../../tests/request-flow.spec.ts) | 已声明，未验证 | 不适用 | 已声明，未验证 | [本地已测](../../../tests/request-flow.spec.ts) | 不适用 |
| order | [本地已测](../../../tests/order.spec.ts) | [本地已测](../../../tests/order.spec.ts) | [本地已测](../../../tests/capture.spec.ts) | [本地已测](../../../tests/run-redaction.spec.ts) | [本地已测](../../../tests/browser-attach.spec.ts) | [本地已测](../../../tests/order.spec.ts) | 不适用 |
| filing-create | [本地已测](../../../tests/filing-flow.spec.ts) | [本地已测](../../../tests/filing-flow.spec.ts) | 已声明，未验证 | 不适用 | 已声明，未验证 | [本地已测](../../../tests/filing-flow.spec.ts) | 不适用 |
| filing-admin | [本地已测](../../../tests/filing-flow.spec.ts) | [本地已测](../../../tests/filing-flow.spec.ts) | 已声明，未验证 | 不适用 | 已声明，未验证 | [本地已测](../../../tests/filing-flow.spec.ts) | 不适用 |
| filing-section-a | [本地已测](../../../tests/filing-flow.spec.ts) | [本地已测](../../../tests/filing-flow.spec.ts) | [本地已测](../../../tests/filing-flow.spec.ts) | [本地已测](../../../tests/filing-flow.spec.ts) | [本地已测](../../../tests/filing-flow.spec.ts) | [本地已测](../../../tests/filing-flow.spec.ts) | 不适用 |
| filing-section-b | [本地已测](../../../tests/filing-flow.spec.ts) | [本地已测](../../../tests/filing-flow.spec.ts) | 已声明，未验证 | 不适用 | 已声明，未验证 | [本地已测](../../../tests/filing-flow.spec.ts) | 不适用 |

“已声明”表示契约具备前提，例如采值和补空需要 readValues。“本地已测”链接到合成数据的断言。“不适用”表示该模块未启用该能力或没有相应字段。“未验证”表示缺少这项行为的独立证据。

局部续填覆盖按条件补空或中断续填，具体断言见对应测试。授权身份、只读副作用及生产环境必须由接入方另行确认。

内置 Seed 仍按旧契约读回创建事实，未声明 outcome.verified。创建前恢复与独立验收由 [本地可恢复适配](../../../tests/support/recoverable-profile.ts) 和 [故障注入](../../../tests/recovery-flow.spec.ts) 验证，仅在测试中启用。
