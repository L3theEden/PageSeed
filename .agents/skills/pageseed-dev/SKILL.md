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

1. **L0 内核纯粹性与公共入口边界**：CLI 入口、命令模块与 `src/core/` 保持系统无关。业务 URL、字段名、CSS 选择器与业务判断放在系统适配层。`src/core/index.ts` 仅导出面向适配层的稳定契约、路由与控件 API，禁止暴露 `origin-guard`、`session-lifecycle`、`attach`、`redact`、`xlsx-append` 等底层内部实现。
2. **附着域护栏与 Hash 片段防泄露**：`fill`、`capture`、`probe` 与附着模式 `fill --scenario` 在请求 CDP 前、拿到页面后及开始每步页面操作前，都必须经过 `assertAllowedOrigin()` 校验。`blockedOrigins` 优先于 `allowedOrigins`；附着场景禁止切换需要不同登录会话的角色环境；`#/` Hash 路由严禁将 OAuth 片段（`#access_token=...`）或查询参数写入 `last-run`、续填命令、日志或探针快照。
3. **敏感字段全链路脱敏**：凡经过控制台日志、`RunReport`、`run.json`、失败恢复命令、`highlightFill` 摘要、`validateCase` 报错、`Scenario` 跨步骤上下文（共享 `redactionMemory`）或诊断包（`export-bundle`）的输出，均须通过 `createRedactor` / `dataError` 脱敏；控件原语错误不得暴露原始定位器、输入值或本机附件路径；`probe`（含同源 iframe 与 `--save`/`--diff`）严禁读取或落盘业务输入实值。
4. **R1/R2、单 worker、零重试与未知熔断**：禁止修改 `playwright.config.ts` 的单 worker / 零重试基线；`fill --scenario`（R1）必须强制拦截任何 `seed` 步骤；造数路径严禁在提交结果未知（`unknown` / 退出码 `2`）时自动重发提交，且 `Scenario` 遇 `unknown` 后必须熔断阻断后续 `seed` 步骤。
5. **契约管线统一**：涉及工作簿明细改动时，统一复用 `detailSchemas()` 同步覆盖 `items` 与 `details`（`workbook`、`template`、`capture`、`xlsx-append`、`fill-selection`、`fill-loop`、`highlight`、`redact`、`recovery`），不要维护两套分叉实现。
6. **保持纯 CLI 定位**：不要引入 TUI 菜单库、本地 Web 服务控制台或运行时大模型 API 依赖。
7. **严禁破坏 `demo` 回归**：`demo/` 与 `src/systems/demo/` 作为 L1-Ref 引擎自测靶场（覆盖 `profile`/`delivery`/`order`/`filing`），改动核心后必须保证全部 demo 与核心单测继续通过。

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
