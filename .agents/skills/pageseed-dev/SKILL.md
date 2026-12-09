---
name: pageseed-dev
description: Architecture guardrails and verification workflow for developing or refactoring PageSeed core engine (src/cli.ts, src/cli/, src/core/, src/systems/*registry.ts) and shared test suites. Use when implementing core refactors, modifying CLI commands, browser attach/session handling, workbook parsing, controls, or core security/redaction logic.
---

# PageSeed 引擎开发与重构规范

用于修改 `src/cli.ts`、`src/cli/`、`src/core/`、`src/systems/registry.ts`、`src/systems/scaffolded-registry.ts` 或继续演进 `docs/next-phase-plan.md` 任务的工程护栏。

## 开始编码前先读

1. `AGENTS.md`（根目录工作约定）
2. `docs/product-definition.md`（确认 L0–L3 分层与 R0–R2 风险分级）
3. `docs/next-phase-plan.md`（查看当前阶段重构拆解与验收标准）
4. 目标修改文件及其对应的 `tests/*.spec.ts`

## 架构红线（不可违反）

1. **L0 内核纯粹性**：CLI 入口、命令模块与 `src/core/` 保持系统无关。业务 URL、字段名、CSS 选择器与业务判断放在系统适配层。
2. **附着域护栏不可绕过**：`fill`、`capture`、`probe` 在请求 CDP 前、拿到页面后及开始页面操作前，都必须经过 `assertAllowedOrigin()` 校验。`blockedOrigins` 优先于 `allowedOrigins`。
3. **敏感字段全链路脱敏**：凡经过控制台日志、`RunReport`、`run.json`、失败恢复命令、`highlightFill` 摘要或诊断包（`export-bundle`）的输出，均须通过 `createRedactor` 脱敏，严禁明文泄露标注了 `sensitive: true` 的数据。
4. **单 worker、零重试与未知先查**：禁止修改 `playwright.config.ts` 的单 worker / 零重试基线；造数路径严禁在提交结果未知（`unknown` / 退出码 `2`）时自动重发提交。
5. **保持纯 CLI 定位**：不要引入 TUI 菜单库、本地 Web 服务控制台或运行时大模型 API 依赖。
6. **严禁破坏 `demo` 回归**：`demo/` 与 `src/systems/demo/` 作为 L1-Ref 引擎自测靶场，改动核心后必须保证全部 demo 与核心单测继续通过。

## 变更与验证门禁

1. 修改过程中先运行受影响的定向测试：
   ```bash
   npx playwright test tests/<affected>.spec.ts
   ```
2. 全部改动完成后，必须依次运行并观察完整结果：
   ```bash
   npm run check
   npm test
   ```
3. 汇报结果时只陈述实际执行过的命令、通过数、产物/证据路径以及未验证范围（如真实内部系统试点环境）。
