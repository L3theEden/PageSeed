# 内部系统接入与 Agent 极速适配指南

本指南面向负责将真实内部 Web 系统接入 PageSeed 的开发者与 Coding Agent。接入遵循 [产品定义与系统化分级](product-definition.md) 中的 **Level 1 → Level 2 → Level 3** 渐进式成熟度模型。

> [!IMPORTANT]
> **靶场与真实系统隔离原则**：仓库内置的 `demo/` 与 `src/systems/demo/` 属于 **L1-Ref 参考靶场**。接入任何内部系统时，必须通过 `ps scaffold` 创建独立的 `src/systems/<system>/`，禁止向 `demo` 添加真实业务字段或环境。

---

## 1. 接入前置准备

先准备已授权测试环境的入口、macOS 执行机、测试角色与登录方式、目标页面 URL 及脱敏样例数据。核实编号与日期类型、枚举与联动规则、实际业务 ID 与只读回读条件，以及自动保存、通知、审批等提交副作用。

### 配置测试环境（L2 本地配置）

将 `config/environments.example.json` 复制为受 Git 忽略的 `config/environments.local.json`。未显式传 `--config` 时，系统会按环境把本机文件叠加到基线；传 `--config <文件>` 时单独读取该文件（全局 `_defaults.blockedOrigins` 仍会自动累加）。`baseUrl` 和 `timeZone` 为必需项。

| 配置 | 用途 |
| --- | --- |
| `baseUrl`、`timeZone`、`role` | 目标实例、业务时区、已授权角色引用（角色名称不控制服务端权限）。 |
| `allowedOrigins`、`blockedOrigins` | 附着授权来源按协议、主机和端口填写。`baseUrl` 来源自动加入允许列表；全局 `_defaults.blockedOrigins` 与环境拒绝项累加，**拒绝优先**。 |
| `loginUrl`、`loginCheckUrl`、`loginDetection` | 登录入口、验证会话的受保护页面，以及登录 URL 前缀或页面标识，用于 `ps login` 和失效提示。 |
| `manualLogin`、`storageState` | 是否每次运行人工登录。默认状态保存于 `.auth/<系统>/<环境>.json`（`0600` 权限），校验后下次自动复用。 |
| `timeoutMs`、`navigationTimeoutMs`、`slowMo` | 托管页面操作、打开页面和观察节奏。 |
| `channel`、`proxy`、`ignoreHTTPSErrors` | 托管会话可选本机 Chrome/Edge、环境代理、已授权测试证书例外。附着会话沿用浏览器自身网络设置。 |
| `cdpUrl` | 本机回环调试端点，附着时可省略显式的 `--cdp`。 |

---

## 2. 按成熟度分级渐进接入（Level 1 → Level 3）

### 脚手架初始化

```bash
npm run ps -- scaffold system <系统名>
npm run ps -- scaffold module <系统名> <模块名>
```

脚手架会生成系统级 `AGENTS.md` / `README.md`、模块级 `schema.ts` / `page.ts` / `README.md`、初始工作簿 `data/<系统名>/<模块名>.xlsx` 与测试骨架 `tests/<系统名>-<模块名>.spec.ts`，并输出 `src/systems/registry.ts` 的注册代码。完成显式注册后，先运行环境诊断：

```bash
npm run ps -- doctor --system <系统名> --env <环境>
```

### Level 1：极速附着填表级（优先交付可用能力）

目标是让业务/QA 在已登录浏览器打开表单后，立即可用 `pageseed fill --url <网址> --case <用例>` 原位填写并保留窗口核对：

1. **定义字段契约（`schema.ts`）**：声明主表 `fields`、明细 `items`、类型（`text` / `number` / `boolean` / `date` / `datetime` / `enum` / `multi` / `file`）与枚举 `options`。
2. **补全就绪与填读逻辑（`page.ts`）**：
   - 填写 `urlPatterns`（精确路径、单段 `*` 或末尾 `/**`）用于按 `--url` 自动选路；
   - `assertReady(page)` 只核验当前已打开页面是否就绪（不依赖 `open`）；
   - `fill(page, data, progress)` 复用 `src/core/controls/form.ts` 原语（如 `unique`、`textValue`、`chooseAsync`），跳过未提供字段，保留未指定明细行；
   - `readValues(page)` 读回页面实值，支持填前/填后对照与 `--only-empty` 覆盖保护。
3. **验证工作簿**：执行 `template init/check` 与 `validate`，并在附着浏览器中试填验证。

### Level 2：契约采值与安全级

在 Level 1 基础上完善工程细节与团队自服务能力：
1. **敏感字段脱敏**：在 `schema.ts` 为敏感输入标注 `sensitive: true`，确保日志、`run.json`、高亮浮层和 `capture` 自动脱敏或跳过。
2. **精确高亮与局部续填**：实现 `fieldLocator(page, field, lineNo)`、声明 `fillEffects`（保护被父字段联动清空的子字段），并在 `fill` 中上报 `Progress` 的 `started` / `verified` 事件。
3. **页面规范与反采**：实现 `readValidationErrors(page)` 扫描表单可见校验红字；格式化输入使用 `textValue(..., normalizeMoney)` 等归一化回调；使用 `ps capture` 验证手填表单反采为规范工作簿。

### Level 3：确定性造数与回归级

只有确认提交副作用、重复提交风险及真实只读回读路径后，才进入 Level 3：
1. **托管导航与造数（`open` + `seed`）**：`open` 负责托管打开页面；`seed` 仅实现明确授权的提交路径，提交前记录可反查原单的键（如 `correlation_ref`），提交后通过业务 ID 真实读回并准确返回 `created` / `rejected` / `unknown`。
2. **多模块编排与回归**：跨页面传递业务 ID 时在 `src/systems/registry.ts` 注册 `Scenario`；补充 `tests/<系统名>-<模块名>.spec.ts` 验证独立上下文与正负向断言。

---

## 3. Agent 接入标准作业流（SOP）

当由 Coding Agent 负责把一个陌生系统接入 PageSeed 时，按以下固定顺序推进：

1. **读规范**：阅读根目录 [AGENTS.md](../AGENTS.md)、[产品定义与系统化分级](product-definition.md) 及本文档；参考 [demo 订单模块](../src/systems/demo/modules/order/page.ts) 核对最新接口形态。
2. **探环境**：检查 `config/environments.local.json` 与 `ps doctor` 状态；使用 `ps login` 或 `ps browser open` 让用户完成一次真实登录并停留在目标表单页。
3. **采事实**：在只读前提下核实页面 URL 模式、就绪元素、控件交互方式、联动关系（`fillEffects`）、自动保存提示、前端校验区域及提交读回方式。
4. **建骨架**：运行 `ps scaffold system/module`，完成 `src/systems/registry.ts` 显式注册。
5. **先 Level 1 后 Level 2/3**：先写通 `schema.ts` + `urlPatterns` + `assertReady` + `fill` + `readValues`，运行 `ps template init/check` 与 `ps validate`；在真实页面跑通 `fill --dry-run` 与附着 `fill` 后，再按需补齐 `seed` 与测试。
6. **回归收尾**：运行受影响测试、`npm run check` 与 `npm test`（单 worker、零重试）。

---

## 4. Agent 极速接入工程抓手（待补强 Backlog）

为进一步缩短陌生系统的首次适配耗时，以下工程增强列为后续核心提效方向：

1. **只读页面结构探针（`ps probe`）**
   - 复用现有 `src/core/attach.ts`（CDP 连接用户已登录标签页），在目标表单页只读提取 URL、页面标题、所有可见输入控件的 `role` / `label` / `name` / `data-testid` / `placeholder`、原生 `<select>` 选项以及校验提示容器，输出结构化 JSON。
   - **收益**：Agent 无需反复试错或盲猜选择器，可直接依据探针输出生成 `schema.ts` 与 `page.ts` 初稿。
2. **“人工实操 + `ps capture` + 请求/DOM 对比”逆向建模**
   - 引导熟悉业务的同事在调试浏览器中手工填完并提交一次复杂表单，结合填前/填后 DOM 快照与提交请求/响应分析，快速识别异步远程下拉、`fillEffects` 联动清空规则、失焦格式化逻辑（如金额千分位）及真实业务 ID 读回接口。
3. **企业高频 UI 组件库薄原语扩展（`src/core/controls/`）**
   - 在现有通用原语基础上，按实际接入系统的 UI 框架（如 Ant Design、Element Plus、Arco Design 等）沉淀轻量可复用 helper，覆盖异步远程搜索下拉、级联选择器、日期范围框、抽屉/弹窗与动态子表，减少 Agent 每次手写复杂等待和断言。
4. **脚手架模板对齐与接入 Skill 固化**
   - 升级 `src/core/scaffold.ts` 生成的 `page.ts` 默认样板，使其开箱预置 `urlPatterns`、`fieldLocator`、`readValidationErrors` 与 `FieldProgress` 标准埋点（对齐 `demo/modules/order`）；同时将第 3 节 SOP 固化为标准 Agent Skill，实现陌生系统“探针采集 → 模块生成 → 模板校验 → 附着实测”流水线化接入。

---

## 5. 真实试点与交接

历史本地验证记录见 [本地里程碑验收](archive/local-milestones.md)。真实试点启动后，由一位非开发者同事按 [日常使用指南](daily-use.md) 在干净的 macOS 环境独立复现安装、登录、Excel 修改、填写/造数与回归验证，并记录首次接入耗时、变更修复范围与未验证边界。运行产物分享前须人工复核脱敏情况。
