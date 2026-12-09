# PageSeed 用户高感知体验缺口专项梳理（对照 `1.0.0-rc.1` 最新代码）

版本：1.1  
日期：2026-12-09  
对照基线：`1.0.0-rc.1`（提交 `67d36f5`，本地 M1–M4 已完成，见 [本地里程碑验收](local-milestones.md)）  
运行基线：macOS + Node 24+，保持纯 CLI 形态（暂不建 TUI/GUI）  
关联文档：[产品路线图](roadmap.md) · [v1.1 详细开发规格](v1.1-ux-enhancement-spec.md)

本页保留 `1.0.0-rc.1` 的缺口调查。v1.1 的工作簿支持范围已收敛到 Microsoft Excel 中维护的 PageSeed `.xlsx` 模板。[当前验收](v1.1-acceptance.md)

---

## 说明：为什么要基于 `1.0.0-rc.1` 重新核对？

最新代码库已完成 M1–M4 的核心工程闭环（CDP 普通/隐私附着、`ps browser open`、`ps login`、`ps doctor`/`list`/`cases`、全表中文错误汇总、`enum`/`items`/占位符、`template init/check`、批量与链路 `seed`、脱敏、`scaffold` 及 0 审计漏洞）。

逐行核对 `src/` 现有实现后，下面明确列出**在 `1.0.0-rc.1` 中依然缺失、但用户日常感知极强**的 **6 大类、16 项能力**（含一处真实存在的安全短板），作为 **v1.1 高感知体验增强** 的实施依据。

---

## 一、安全感与“防误操作”护栏（最高感知）

### 1. 生产环境域名防呆护栏（`allowedOrigins` / `blockedOrigins`）— `rc.1 未实现（高危短板）`
- **代码核查**：`src/core/attach.ts:263-320` 仅检查 `isOrigin(page.url(), desired)`，**未核对 `--url` 是否属于当前环境授权域，也没有黑名单拦截生产域名**。
- **真实风险**：用户浏览器同时开着测试与生产标签页时，贴错 URL 会直接往生产表单写测试数据。
- **方案**：在 `Environment` 与配置顶层增加 `allowedOrigins` / `blockedOrigins`，附着连接前与填写前双次硬拦截。
- **归属**：**v1.1-A（P0）**

### 2. 已有表单覆盖保护（`--only-empty`）— `rc.1 未实现（已有 readValues 基础）`
- **代码核查**：`src/core/run.ts:232` 已支持 `before = await module.readValues?.(active)` 并输出 `page.comparison`，但尚未在 `fill` 前拦截覆盖。
- **真实场景**：用户在表单里已手填部分字段，希望 PageSeed 只补填空白框，不冲掉刚手填的内容。
- **方案**：基于现有 `readValues` 在 `run.ts` 过滤非空字段，免改各页面模块即可全局生效。
- **归属**：**v1.1-A（P0）**

### 3. 页面内临时高亮与非侵入摘要浮层 — `rc.1 未实现`
- **真实场景**：填写瞬间完成，用户肉眼看不清页面到底改了哪几个框。
- **方案**：填写完成后给实际写入/清空的控件加短时无侵入描边高亮，并在右下角弹出 4 秒自动淡出的计数摘要（支持 `--no-highlight`，敏感运行仅显计数不显值）。
- **归属**：**v1.1-B（P1）**

---

## 二、极简输入与“少记忆”体验

### 4. 按 `--url` 自动反推 `system` / `env` / `module` — `rc.1 未实现`
- **代码核查**：`src/cli.ts:142-143` 仍强要求 `--module`，且默认回退 `demo/local`。
- **方案**：模块声明 `urlPatterns`，贴入 `--url` 自动反推系统、环境、模块及默认工作簿；多命中报歧义清单。
- **归属**：**v1.1-A（P0）**

### 5. 全局 `bin` 短命令 + macOS 剪贴板（`--url-clip` / `--copy-id`）+ `ps last` — `rc.1 未实现`
- **代码核查**：`package.json` 无 `bin` 入口，`src/cli.ts` 无剪贴板与上次上下文复用。
- **方案**：暴露 `pageseed` 全局命令，接入 macOS `pbpaste`/`pbcopy`，并增加 `ps last [--case <id>]`（只记非敏感路由元数据）。
- **归属**：**v1.1-A（`bin` + 剪贴板） / v1.1-B（`ps last`）**

### 6. 字段级局部重填与跳过（`--only` / `--skip`）— `rc.1 未实现`
- **代码核查**：`src/cli.ts` 仅有 `--set` 覆写和 `--param` 导航参数，无字段白名单/黑名单过滤。
- **方案**：新增 `--only f1,f2` 与 `--skip f3`，校验字段名存在于 schema。
- **归属**：**v1.1-A（P0）**

### 7. 终端输出人类可读摘要表（默认表格 + `--json` 选项）— `rc.1 为纯 JSON/原始对象输出`
- **代码核查**：`src/cli.ts:60-62` 的 `show()` 与 `src/core/run.ts:239` 的 `page.comparison` 直接打印 JSON 或原始对象数组，人工扫一眼阅读费力。
- **方案**：`list`、`cases`、`runs` 与填写对比默认打印紧凑对齐表格，提供 `--json` 保持脚本/Agent 机器可读性。
- **归属**：**v1.1-A（P1）**

---

## 三、反向采值：手工填完一键沉淀为 Excel 用例

### 8. 从当前页面反向采集用例（`ps capture`）— `rc.1 未实现（已具备全部底层积木）`
- **代码核查**：`rc.1` 已有 `module.readValues(page)` 与 `src/core/template.ts` 的规范写入能力，唯缺把两者串起来的 `capture` 入口。
- **方案**：附着页面读回全部主表/明细值，单向生成新 `.xlsx` 或非破坏性追加新行（自动设 `@` 文本格式、禁止覆盖已有 `case_id`）。
- **归属**：**v1.1-B（P1，极高感知）**

---

## 四、真实企业前端表单的“隐形坑”

### 9. 格式化输入框归一化回读校验 — `rc.1 未实现`
- **代码核查**：`src/core/controls/form.ts:15-19` 的 `textValue` 严格断言 `expect(control).toHaveValue(expected)`。金额 `1000` 失焦变 `1,000.00` 或 `¥1,000.00` 会直接误判失败。
- **方案**：`textValue` 支持可选 `normalize` 回调并提供金额/空白内置归一化函数。
- **归属**：**v1.1-C（P1）**

### 10. 表单前端校验错误自动扫描提示 — `rc.1 未实现`
- **方案**：模块可选实现 `readValidationErrors(page)`，Fill 结束后扫描可见红字提示并在摘要中以 `[页面告警]` 列出。
- **归属**：**v1.1-C（P2）**

### 11. 原生 `alert`/`confirm` 弹窗显式监听与全局 Loading 等待 — `rc.1 未实现`
- **方案**：`run.ts` 显式监听记录 `page.on('dialog')`，`controls/form.ts` 增加 `waitForSettled` 与 `switchTab` 轻量 helper。
- **归属**：**v1.1-C（P2）**

---

## 五、macOS 办公生态下的 Excel 细节痛点

### 12. 零宽字符 / 不可见空白检测 — `rc.1 未实现`
- **代码核查**：`src/core/workbook-fields.ts` 未检测 `U+200B`、`U+FEFF`、`U+00A0`（NBSP）。从飞书/企微复制单号粘贴后肉眼不可见，提交接口神秘报 422。
- **方案**：校验阶段检测并报精确坐标与 Unicode 码位。
- **归属**：**v1.1-C（P1，成本极低）**

### 13. 用例中文名称列 `case_name` — `rc.1 未实现`
- **代码核查**：`src/core/workbook.ts:175` 仅允许 `case_id`、`enabled` 与 schema 字段，新增 `case_name` 会报未知列。
- **方案**：支持可选保留列 `case_name`，用于 `cases`、`runs` 与模板说明展示中文业务含义。
- **归属**：**v1.1-C（P1）**

### 14. macOS 第三方表格软件（WPS / Numbers / 飞书导出 `.xlsx`）兼容核验 — `rc.1 未实测`
- **代码核查**：`src/core/workbook.ts:76` 严格拒绝任何 `RichText`，且未针对 WPS / Numbers 导出的带边框纯样式空行做专门测试。
- **方案**：补充实测用例，忽略纯样式幽灵空行并评估纯样式 `RichText` 的受控处理提示。
- **归属**：**v1.1-C（P2）**

---

## 六、失败后的快速恢复与证据直达

### 15. 失败现场清单与 `--only` 续填命令建议 — `rc.1 未实现`
- **代码核查**：`src/core/run.ts:283-288` 仅打印最后一步与错误文本，未汇总已完成/未完成字段。
- **方案**：失败时输出已完成、出错与剩余字段清单，直接拼出 `--only <剩余字段>` 续填命令。
- **归属**：**v1.1-A（P1）**

### 16. macOS 证据一键打开提示 — `rc.1 未实现`
- **方案**：生成 `failure.png` 或 `trace.zip` 时直接输出可复制命令：`open output/runs/.../failure.png` 与 `npx playwright show-trace ...`。
- **归属**：**v1.1-A（P1，极低成本）**

---

## 汇总映射表（对照 `1.0.0-rc.1`）

| 编号 | 能力名称 | `1.0.0-rc.1` 状态 | 感知度 | 归属批次 |
| --- | --- | --- | --- | --- |
| 1 | Attach 域名防呆（`allowedOrigins`/`blockedOrigins`） | 缺失（安全短板） | 极高 | **v1.1-A** |
| 2 | 已有表单覆盖保护（`--only-empty`） | 缺失（已有 `readValues`） | 极高 | **v1.1-A** |
| 3 | 页面内临时高亮与轻摘要浮层 | 缺失 | 极高 | **v1.1-B** |
| 4 | 按 `--url` 自动反推 `system`/`env`/`module` | 缺失 | 极高 | **v1.1-A** |
| 5 | 全局 `bin` + macOS 剪贴板 + `ps last` | 缺失 | 高 | **v1.1-A / B** |
| 6 | 字段级局部重填与跳过（`--only`/`--skip`） | 缺失 | 高 | **v1.1-A** |
| 7 | 终端默认紧凑表格摘要（保留 `--json`） | 缺失（现为纯 JSON） | 高 | **v1.1-A** |
| 8 | 页面反向采值生成 Excel 用例（`ps capture`） | 缺失（已有底层积木） | 极高 | **v1.1-B** |
| 9 | 格式化输入框归一化回读校验 | 缺失 | 极高 | **v1.1-C** |
| 10 | 表单前端校验错误扫描提示 | 缺失 | 高 | **v1.1-C** |
| 11 | 原生弹窗监听与 Loading / Tab 辅助原语 | 缺失 | 高 | **v1.1-C** |
| 12 | 零宽字符 / NBSP 不可见空白检测 | 缺失 | 极高 | **v1.1-C** |
| 13 | 用例中文名称列 `case_name` | 缺失 | 高 | **v1.1-C** |
| 14 | WPS / Numbers / 飞书导出 `.xlsx` 兼容实测 | 未验证 | 高 | **v1.1-C** |
| 15 | 失败现场进度清单 + `--only` 续填命令 | 缺失 | 高 | **v1.1-A** |
| 16 | macOS 失败证据一键打开命令提示 | 缺失 | 中~高 | **v1.1-A** |
