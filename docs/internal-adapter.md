# 内部系统接入与 Agent 极速适配指南

本指南面向负责将真实内部 Web 系统接入 PageSeed 的开发者与 Coding Agent。接入遵循 [产品定义与系统化分级](product-definition.md) 中的 **Level 1 → Level 2 → Level 3** 渐进式成熟度模型。

> [!IMPORTANT]
> **靶场与真实系统隔离原则**：仓库内置的 `demo/` 与 `src/systems/demo/` 属于 **L1-Ref 参考靶场**。接入任何内部系统时，必须通过 `ps scaffold` 创建独立的 `src/systems/<system>/`，禁止向 `demo` 添加真实业务字段或环境。

---

## 1. 接入前置准备

先准备已授权测试环境的入口、macOS 执行机、测试角色与登录方式、目标页面 URL 及脱敏样例数据。核实编号与日期类型、枚举与联动规则、实际业务 ID 与只读回读条件，以及自动保存、通知、审批等提交副作用。

### 配置测试环境（L2 本地配置）

将 `config/environments.example.json` 复制为受 Git 忽略的 `config/environments.local.json`。默认将本机环境叠加到基线。`--config <文件>` 单独指定环境列表，全局 `_defaults.blockedOrigins` 仍会累加。显式配置未写 `defaultEnv` 时可沿用基线的环境名偏好。`baseUrl` 和 `timeZone` 为必需项。

| 配置 | 用途 |
| --- | --- |
| `baseUrl`、`timeZone`、`role` | 目标实例、业务时区、已授权角色引用（角色名称不控制服务端权限）。 |
| `allowedOrigins`、`blockedOrigins` | 附着授权来源按协议、主机和端口填写。`baseUrl` 来源自动加入允许列表；全局 `_defaults.blockedOrigins` 与环境拒绝项累加，**拒绝优先**。 |
| `loginUrl`、`loginCheckUrl`、`loginDetection` | 登录入口、验证会话的受保护页面，以及登录 URL 前缀或页面标识，用于 `ps login` 和失效提示。 |
| `manualLogin`、`storageState` | 是否每次运行人工登录。默认状态保存于 `.auth/<系统>/<环境>.json`（`0600` 权限），校验后下次自动复用。 |
| `timeoutMs`、`navigationTimeoutMs`、`slowMo` | 托管页面操作、打开页面和观察节奏。 |
| `channel`、`proxy`、`ignoreHTTPSErrors` | 托管会话可选本机 Chrome/Edge、环境代理、已授权测试证书例外。附着会话沿用浏览器自身网络设置。 |
| `cdpUrl` | 本机回环调试端点，附着时可省略显式的 `--cdp`。 |
| `_defaults.defaultSystem`、`_defaults.defaultEnv` | 设置常用的已注册系统和环境。多系统时需要明确目标，按网址附着仍以授权来源匹配为准。 |

`env init` 可生成待合并的配置片段，随后用 `doctor` 检查端口与环境。已有本机配置由使用者合并。

```bash
npm run ps -- env init --system pilot --env uat --base-url https://uat.example.invalid --port 9222
npm run ps -- doctor --system pilot --env uat
```

---

## 2. 按成熟度分级渐进接入（Level 1 → Level 3）

### 脚手架初始化

```bash
npm run ps -- scaffold system <系统名>
npm run ps -- scaffold module <系统名> <模块名>
```

脚手架会生成系统级 `AGENTS.md` / `README.md`、模块级 `schema.ts` / `page.ts` / `README.md`、初始工作簿 `data/<系统名>/<模块名>.xlsx` 与测试骨架 `tests/<系统名>-<模块名>.spec.ts`。模块在 `src/systems/scaffolded-registry.ts` 中通过静态导入显式注册。新模块统一从 [L0 公共入口](../src/core/index.ts) 导入契约和控件原语。先运行环境诊断：

```bash
npm run ps -- doctor --system <系统名> --env <环境>
```

生成的样板使用同一份示例契约生成主表和 `lines` 明细，仅更新已确认的现有行。把标题、表单、业务行号属性和控件定位换成已取证的页面事实。没有明细时同步删除明细契约、定位和读回分支，再生成新模板。样板不提交。第二个同路径样板的接入和回读见[独立工程测试](../tests/scaffold.spec.ts)。

### Level 1：极速附着填表级（优先交付可用能力）

目标是让业务/QA 在已登录浏览器打开表单后，立即可用 `pageseed fill --url <网址> --case <用例>` 原位填写并保留窗口核对：

1. **定义字段契约（`schema.ts`）**：声明主表 `fields`、默认明细 `items` 或具名明细 `details`，并配置字段类型和枚举 `options`。用 `defineWorkbookSchema` 的条件校验回调处理字段冲突和条件必填。`validate` 与 `fill` 允许未填完的草稿，`seed` 会合并报告静态和条件必填问题。明细问题可指定 `sheet` 和 `lineNo` 供 CLI 定位 Excel 行。
2. **补全就绪与填读逻辑（`page.ts`）**：
   - 填写 `urlPatterns` 用于按 `--url` 自动选路，支持 History 路径和 Hash 路径（例如 `/portal/#/form/*/edit`）。`*` 匹配一个非空路径段，末尾 `/**` 匹配后续路径段，`#/` 两侧分别匹配。无 `urlQuery` 时保持原有路径规则，同路径子表按下文声明参数约束。
   - `assertReady(page, intent = 'fill')` 核对实际表单、当前身份及权限，独立于 `open`。兼容单参数实现。采值会多次传入 `'capture'`，不得编辑或取锁。
   - `fill(page, data, progress)` 复用 `src/core/index.ts` 导出的原语（如 `unique`、`textValue`、`chooseAsync`），跳过未提供字段，保留未指定明细行；
   - `readValues(page)` 读回页面实值，支持填前/填后对照与 `--only-empty` 覆盖保护。
3. **验证工作簿**：执行 `template init/check` 与 `validate`，并在附着浏览器中试填验证。

#### 同路径子表与对象确认

`matchesPageUrl(url, patterns, urlQuery?)` 保留旧的两参数调用。路径匹配后，`urlQuery` 各键必须同时满足。字符串精确匹配，前缀规则的 `except` 排除完整值。按 URLSearchParams 解码，`+` 表示空格，大小写敏感。Hash 内层有键时优先使用，即使值为空也不回退。缺键才使用外层。同一来源重复值完全相同可接受，冲突值不匹配。`--module` 只消除候选歧义，不能绕过已声明的约束。

实际填写、采值和附着场景使用相同的模块规则。若提供参数约束，传入完整表单地址。托管 `open` 也需进入满足约束的最终地址。核对来源、表单标题和就绪状态。仅靠 URL 无法判断对象时，实现 `readIdentity(page)`，使用只读来源返回稳定、非空、可跨次比较的记录与会话标识。就绪检查前后都要能读取它。标识变化立即停止，不尝试切换到另一条记录。

[可直接核对的声明示例](../.agents/skills/pageseed-onboarding/references/page-module-checklist.md)覆盖内外层参数、空值、排除项与复合行标识。

### Level 2：契约采值与安全级

在 Level 1 基础上完善工程细节与团队自服务能力：
1. **敏感字段脱敏**：在 `schema.ts` 为敏感输入标注 `sensitive: true`，确保日志、`run.json`、高亮浮层和 `capture` 自动脱敏或跳过。
2. **精确高亮与局部续填**：实现 `fieldLocator(page, field, lineNo, detail)`、声明 `fillEffects`（保护被父字段联动清空的子字段），并在 `fill` 中上报 `Progress` 的 `started` / `verified` 事件（具名明细附带 `detail`）。
3. **页面规范与反采**：实现 `readValidationErrors(page)` 扫描表单可见校验红字；格式化输入使用 `textValue(..., normalizeMoney)` 等归一化回调；使用 `ps capture` 验证手填表单反采为规范工作簿。

#### 保护局部输入

- `contextFields` 指定主表只读定位键。`detailContextFields` 按表键列出有顺序的单列或复合标识。始终先按表名和 `line_no` 找行，再按原始类型逐项确认。定位值只供适配器核对，禁止写回或显式筛选。遇到重复、换行、缺列或不一致时停止。新建行由适配器按已确认的插入规则处理。
- `fillEffects` 从可能被修改的字段指向会被它影响的字段。主表键可逐级指向下游，`lines.kind` 指向 `lines.attachment` 仅影响同行，`details.lines` 表示整表。只有 `--only-empty` 保护已有实值。仅有行号的占位行没有业务值。缺乏可靠读回时应停止。
- 适配器需支持分次传入的稀疏主字段与单行明细。写前检查稳定对象和全部相关行，再进行目标操作。使用 `progress(step, undefined, { field, lineNo, detail, stage })` 上报开始和控件核验。旧 `items` 可以省略 `detail`。在运行中遇到意外联动时停止，保留现场交人核对，禁止自动写回旧值。
- 先区分响应缺键、空值、停用和版本不支持，再核对角色及条件、渲染、唯一定位、读回。隐藏不代表为空。只有明确规则排除才跳过，证据不足时停止依赖该值的操作。例见[条件字段判断](../tests/support/conditional-field.ts)和[测试](../tests/workbook-conditional-details.spec.ts)。
- `capture` 核对已打开页面及会话，在文件发布前再次确认。测试应统计实际编辑、上传、导航和提交，检查失败前后原文件字节。页面读取、采值写表与业务提交分别取证。

### Level 3：确定性造数与回归级

只有确认提交副作用、重复提交风险及真实只读回读路径后，才进入 Level 3：
1. **托管导航与造数（`open` + `seed`）**：`open` 负责托管打开页面；`seed` 仅实现明确授权的提交路径，提交前记录可反查原单的键（如 `correlation_ref`），提交后通过业务 ID 真实读回并准确返回 `created` / `rejected` / `unknown`。
2. **多模块编排与回归**。运行 `npm run ps -- scaffold scenario <系统名> <场景名>` 生成 `src/systems/<系统名>/scenarios/<场景名>.ts` 和 `tests/<系统名>-scenario-<场景名>.spec.ts`，并自动写入静态注册。用 `ps list --system <系统名>` 核对。将模板中的模块名和用例替换为该系统已注册的模块与实际工作簿用例。先检查 `exitCode` 和 `ctx.dryRun`，再从本次 `created` 结果取真实编号，经 `params` 或已声明覆写传递。下游要求独立验收时须显式检查 `verified === true`。按需使用不同 `env` 隔离角色。先运行 `ps seed --system <系统名> --scenario <场景名> --dry-run --json` 校验已知步骤。脚手架首步为 Fill，以 Seed 模式执行的步骤需由模块实现 `seed`。在授权环境设置生成测试所用的 `PAGESEED_<SYSTEM>_TEST_URL`，补齐独立上下文、业务读回和正负向断言后验证正式流程。

---

## 3. 可选的创建前恢复与独立验收

从 [公共入口](../src/core/index.ts) 导入 `PageModule`、`PrepareSeed`、`SeedContext`、`SeedPreparation` 和 `SeedOutcome`。旧模块和细粒度导入可继续使用。不要直接依赖会话池、拦截器或文件存储实现。

| 阶段 | 允许的动作和必须核实的事实 |
| --- | --- |
| 本地加载 | 应用覆写并做模式校验。`requiredForSeed` 配合静态检查，`assertCaseValid(row, schema, 'seed')` 合并条件检查。没有独立 `seed` 的模块不做 Seed 预检。 |
| `prepareSeed` | 仅读取输入、材料和私有记录。预览不启动浏览器、不取占用、不记发送意图。可选 `--record` 只记脱敏预览。实际执行可取得本机占用。钩子在返回准备对象前失败时自行释放已取得的资源。 |
| `beforeOpen` | 建立托管会话后，核验身份、环境和稳定业务键。返回三态结果即短路，不再开新表单。只有允许新建才返回 `undefined`。需拦截保护的适配声明 `isolated: true`，使用阻止 Service Worker 的独立上下文，共享场景不满足时拒绝运行。 |
| `open → assertReady → fill` | 即时上传、失焦保存等保护必须在首次副作用之前安装。每个动作都要核对对象、内容和允许范围。 |
| `beforeSubmit → seed` | 可选的 `beforeSubmit` 复核会话和输入。只发送一次，按可信回执中的真实编号独立查询。前端提示、当前输入或预拼编号不足以确认创建。 |
| 返回与清理 | 统一处理结果和退出码。已取得的准备对象由 `finally` 调用可选的 `dispose`，清理异常要保留创建事实。场景按顺序执行，禁止捕获异常后绕过未决或验收失败的阻断。 |

### 复用本地检查点

[可恢复的本地适配](../tests/support/recoverable-profile.ts)使用合成身份和本地服务，展示一次提交与独立读回。它只在测试中装配，普通模块不会自动获得幂等性。对每个接入系统，明确以下约束。

1. 选择稳定、受保护、所有同目标执行者共用的本机目录，例如 `.pageseed-checkpoints/`，放在普通台账与清理范围之外。目录权限 0700，文件 0600。不能随工作簿路径或运行号改变。稳定键来自业务事实，不能把每次展开的占位符直接用作恢复键。
2. 通过 `openCheckpoint` 绑定系统、模块、环境、身份、业务键、已有编号、允许动作及上限。传入首次执行的 `runId`、`now` 和业务时区，借助 `ctx.restoreInput(basis)` 重新解析原用例与覆写。将模板版本、规范化数据和材料指纹一起比较，已完成步骤先独立复核再跳过。
3. 在允许发送的精确位置调用 `send` 比较预期与实际目标和内容，先原子发布意图，再转发。禁用重试、禁止跟随写请求重定向。用 `receipt` 单独保存回执，独立验收 PASS 后才 `confirm`。无法确认归属的占用、旧版本、损坏、冲突或遗留意图均禁止重新发送。不能用更换工作簿、删除台账或另起目录绕过保护。
4. 按原键查询，唯一命中后再比对实际编号、身份和内容。查无、延迟、多条、登录失效、浏览器关闭、网关错误和回执矛盾要保留未决证据。不要自动移除占用或未决记录。工具适用于可信的本机存储，跨机器需验证服务端幂等支持。
5. 附件以 `readMaterial` 核对允许目录、大小和内容摘要，上传前复核并使用已核验的字节。将本地存在、页面已选、服务端接收、正确行绑定和最终可读分开取证。`checkBinding` 比较内容、目标、表和行。回执为空或证据不完整时不允许确认。服务端转换需有可信语义比对。保存中断后先查绑定，不盲目重传。见[附件测试](../tests/checkpoint.spec.ts)。

### 验收与证据

将工作簿预期、有效原始行推导的汇总、可信归档与实际持久化读回分开。初始化只检查初始化约束，完成态再要求所有适用证据。`verifyReadback` 生成一份可序列化结论，`verificationMarkdown` 从同一结果生成表格。字段只能用稳定键，别名只在同一份报告中关联相等值，只有 `publicCount: true` 才公开经确认的非负整数计数。

确定差异为 FAIL，缺少关键来源或仅有结构证据为 INCOMPLETE。仅 PASS 对应 `verified: true`。已确认创建但未通过验收保留真实编号并返回 `verified: false`。创建事实不明必须返回 `unknown`。对照[结果与退出码](daily-use.md#看懂单条实际执行的结果)和[独立报告示例](archive/v1.3.0/acceptance.md)。

## 4. Agent 接入标准作业流（SOP）

当由 Coding Agent 负责把一个陌生系统接入 PageSeed 时，按以下固定顺序推进：

1. **读规范**：阅读根目录 [AGENTS.md](../AGENTS.md)、[产品定义与系统化分级](product-definition.md) 及本文档；参考 [demo 订单模块](../src/systems/demo/modules/order/page.ts)（单明细与基础 `seed`）以及 [demo 申报模块](../src/systems/demo/modules/filing-section-a/page.ts) / [多章节场景](../src/systems/demo/filing-flow.ts)（条件校验、`details` 多明细、`inFrame`、多角色 `Scenario`）核对最新接口形态。
2. **探环境**：检查 `config/environments.local.json` 与 `ps doctor` 状态；使用 `ps login` 或 `ps browser open` 让用户完成一次真实登录并停留在目标表单页。
3. **采事实**：用 `ps probe --url … --json` 核实路由建议、就绪元素、控件及校验区域。另行核实联动关系（`fillEffects`）、自动保存和有权限验证的读回方式。
4. **建骨架**：运行 `ps scaffold system/module`，检查生成的静态注册与示例定位器。
5. **先 Level 1 后 Level 2/3**：先写通 `schema.ts` + `urlPatterns` + `assertReady` + `fill` + `readValues`，运行 `ps template init/check` 与 `ps validate`；在真实页面跑通 `fill --dry-run` 与附着 `fill` 后，再按需补齐 `seed` 与测试。
6. **回归收尾**：运行受影响测试、`npm run check` 与 `npm test`（单 worker、零重试）。

---

## 5. 页面探针与复杂控件

```bash
npm run ps -- probe --url http://127.0.0.1:4173/order/new --cdp http://127.0.0.1:9222 --scope form --json
npm run ps -- probe --url http://127.0.0.1:4173/order/new --cdp http://127.0.0.1:9222 --save output/form-before.json
# 在浏览器手动触发联动后使用同一网址和范围
npm run ps -- probe --url http://127.0.0.1:4173/order/new --cdp http://127.0.0.1:9222 --diff output/form-before.json --json
```

`probe` 按环境护栏附着到精确匹配的已打开标签页，模块注册前即可使用。它会扫描顶层文档和可见的同源 iframe，跨域 iframe 只标记跳过。`--no-frames` 仅扫描顶层。`--scope` 在顶层匹配容器，并扫描该容器内的同源 iframe。JSON 提供路由建议、标题、表单、控件、原生下拉选项和校验区域结构。Hash 路由的建议会保留 `#/` 结构并用通配符替换动态段，查询值和 OAuth 片段会脱敏。当前输入值、选中项和校验文案留在页面中。用 `--save` 保存结构基线，再用 `--diff` 检查新增、消失、必填或禁用状态和下拉选项的变化。

从 [L0 公共入口](../src/core/index.ts) 导入通用控件原语：
- **基础与选择**：`unique`、`textValue`、`normalizeMoney`、`chooseAsync`、`choosePortalOption`、`chooseCascade`、`switchValue`、`checkboxGroupValue`、`radioGroupValue`；
- **富输入与附件**：`fileValue`（支持隐藏 `input[type="file"]` 上传/清空与自定义校验）、`richTextValue`（`contenteditable` / 文本框归一化回读）、`calendarDateValue`（自定义日历面板薄原语）；
- **容器与明细行**：`inFrame`（同源 iframe）、`drawerControl`、`dialogControl`、`switchTab`、`waitForSettled`、`visibleAlerts`、`ensureDetailRow`、`ensureDetailRowByKey`、`removeDetailRow`。

模块仍需提供业务选项、就绪条件和联动规则。

用 `ps capture` 把一个实际手填过的获准样例保存为标准用例。Level 3 的写入副作用及读回接口仍由接入方在授权测试环境核实。[接入技能](../.agents/skills/pageseed-onboarding/SKILL.md)

---

## 6. 变更影响与交接

| 需求变化 | 修改位置 | 先验证什么 |
| --- | --- | --- |
| 业务值、草稿、明细内容 | 工作簿副本 | 模板检查、启用用例、逐例预览、附件归属 |
| 字段类型、枚举、适用性 | schema、条件校验、模板和升级逻辑 | 正反样例、旧表迁移、敏感遗漏、空值与零值 |
| 选择器、渲染、联动、同路径子表 | 页面模块、路由声明、只读身份 | 两个页面的选路、只读计数、已有值保护、稀疏行与中断 |
| 角色、来源、部署 | 本机环境配置 | doctor、拒绝优先、独立登录与身份复核 |
| 流程次序、验收和结果传递 | 场景与只读断言 | 真实编号、角色隔离、未知与验收失败均无后续步骤 |
| 公共行为 | L0 契约、CLI 分派、脚手架 | 跨页面反例、旧导入、历史台账、能力清单和三个技能示例 |

按[回归检查单](../.agents/skills/pageseed-dev/references/maintenance.md)选取定向测试。内置模块清单可用 `node tests/support/module-matrix.ts` 输出，方法存在只表示声明。每项通过都要回到实际业务断言。

历史本地验证记录见 [本地里程碑验收](archive/local-milestones.md)。真实试点启动后，由一位非开发者同事按 [日常使用指南](daily-use.md) 在干净的 macOS 环境独立复现安装、登录、Excel 修改、填写/造数与回归验证，并记录首次接入耗时、变更修复范围与未验证边界。运行产物分享前须人工复核脱敏情况。
