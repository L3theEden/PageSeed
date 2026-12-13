---
name: pageseed-dev
description: 开发或重构 PageSeed 公共引擎、CLI、路由与会话、工作簿解析、造数恢复、脱敏或脚手架时使用。定位公共契约和受影响回归。
---

# PageSeed 引擎开发

读 `AGENTS.md`、`README.md`、`docs/product-definition.md`、目标实现和对应测试。涉及系统适配时再读该系统的工作约定和模块文件。

1. 先用跨页面正反例确认共性。解析和分派归 CLI，通用执行归 `src/core/`，业务规则归适配层。新模块从 `src/core/index.ts` 使用稳定契约，兼容原导入。
2. 按[执行、恢复与回归检查单](references/maintenance.md)追踪影响。保持纯 CLI、显式注册、只读边界和逐步授权。未知提交只查原记录，验收未通过停止交接。
3. 先跑定向测试，再依次执行 `npm run check` 和 `npm test`。保持单 worker、零重试。用业务读回及副作用计数验证结果，报告命令、证据和未验证环境。

保护已有数据、会话和未决检查点。不得把私有路径、实值、令牌或真实系统细节引入公共代码和可分享证据。
