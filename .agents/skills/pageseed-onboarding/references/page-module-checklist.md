# PageModule 接口与控件检查清单

对照参考实现：`src/systems/demo/modules/order/`（基础与单明细）、`src/systems/demo/modules/filing-section-a/`（条件校验与多具名明细）、`src/systems/demo/modules/filing-section-b/`（同源 iframe）、`src/systems/demo/filing-flow.ts`（多步/多角色 `Scenario`）、`src/core/module.ts`。

## 1. `schema.ts` 字段定义检查

- [ ] `moduleId` 与注册表中的模块名一致，`version` 从 `1` 起步；
- [ ] 需要保留前导零的编号（如工号、单号、物料号）设为 `kind: 'text'`，不要用 `number`；
- [ ] `enum` 提供稳定的 `code`、`label` 与常用 `aliases`（中英文别名），必要时设 `clearable: false`；
- [ ] 仅在造数提交时必填的字段设 `requiredForSeed: true`（局部 `fill` 仍允许留空跳过）；**动态条件题不要设静态 `requiredForSeed: true`**，改用 `defineWorkbookSchema(base, validateCase)` 按 `mode` 区分：`validate`/`fill` 拦截字段冲突，`seed` 拦截条件必填缺失；
- [ ] 单明细子表可用 `items.fields`，**多张异构子表用 `details: { <sheetName>: { label, fields } }`**（表名不可与 `meta`/`data`/`help`/`items` 冲突且符合 Excel ≤31 字符规范），默认通过正整数 `line_no` 与主表 `case_id` 关联；
- [ ] 身份证、手机号、地址备注、账号、附件路径等隐私或业务敏感字段标记 `sensitive: true`（主表与 `items`/`details` 均支持）。

## 2. `page.ts` 分级实现检查

### Level 1（附着填表）
- [ ] `dataFile` 指向默认脱敏样例路径（如有）；
- [ ] `urlPatterns` 填写准确路径或通配，支持 History 与 `#/` Hash 路径（如 `'/order/new'`、`'/filing/*/section/a'`、`'/portal/#/filing/*/section/a'`、`'/apply/**'`）；需要从 Hash URL 解析路径参数时复用 `parseRoutePath`；
- [ ] `autoSaveNotice` 如实写明页面是否自动保存或何时写入服务端；
- [ ] `assertReady(page)` 只验证当前页可见就绪标记，不调用 `page.goto()`；
- [ ] `fill(page, data, progress)` 对 `undefined` 字段跳过，支持 `null`（Excel 中 `__CLEAR__`）清空；存在条件展开题时按父→子顺序填写并显式等待子题可见；统一从 `src/core/index.ts` 导入通用原语（`unique`、`textValue`、`chooseAsync`、`choosePortalOption`、`chooseCascade`、`switchValue`、`checkboxGroupValue`、`radioGroupValue`、`fileValue`、`richTextValue`、`calendarDateValue`、`drawerControl`、`inFrame`、`ensureDetailRow`、`ensureDetailRowByKey` 等；其中 `inFrame` 仅支持同源 iframe）；
- [ ] `readValues(page)` 读取主表、明细 `items` / `details`（每行带唯一正整数 `line_no`）实值，**未展开的条件隐藏字段先判断可见性（如 `isVisible()`），隐藏时返回 `undefined` 而非强读超时**，保证 `--only-empty`、填前后对照与 `ps capture` 稳定工作。

### Level 2（契约采值与安全）
- [ ] `fill` 中每个字段写入前后触发 `progress(step, undefined, { field, lineNo, detail, stage: 'started' | 'verified' })`（具名明细传 `detail` 表名），确保失败时可生成精准续填进度；
- [ ] `fieldLocator(page, field, lineNo, detail)` 返回对应控件 Locator（兼容 3 参或 4 参），支撑页面内临时高亮；
- [ ] `fillEffects` 声明父字段变更会连带清空的子字段（例如 `{ country: ['city'] }` 或条件题父子映射），防止 `--only-empty` 或局部填写误留脏关联值；
- [ ] `readValidationErrors(page)` 扫描表单可见校验提示（可复用 `visibleAlerts`）；
- [ ] 金额、去空格等失焦格式化控件使用 `textValue(control, value, normalizeMoney)` 或自定义归一化器。

### Level 3（确定性造数与回归）
- [ ] `open(page, environment, params)` 使用 `navigate(page, url, environment)` 完成托管导航，按需消费 `params` 拼装动态路由（如 `filing_id`）；
- [ ] `seed(page, data, progress)` 先调 `assertCaseValid(data, schema, 'seed')` / `assertSeedInput(data, schema)` 校验静态与条件必填项；
- [ ] 提交前记录唯一查询键（`correlation_ref` 或业务前缀），提交后按真实只读途径读回业务记录并核对字段；
- [ ] 严格返回三态之一：`{ status: 'created', businessId, evidence }`、`{ status: 'rejected', reason }` 或 `{ status: 'unknown', reason, lookup }`。严禁在结果未知时盲目重试提交；
- [ ] 用 `ps scaffold scenario` 生成并注册跨模块场景 `(ctx: ScenarioContext) => Promise<number>`。仅在前一步 `outcome?.status === 'created'` 时将 `businessId` 通过 `params` 传给下一步，按需通过 `env` 隔离多角色会话，尊重 `ctx.dryRun` 与 R1 `fill --scenario` 禁提交护栏。

## 3. 常见避坑

- **多匹配歧义**：`unique(control)` 在命中超过 1 个元素时会立即报错，需先限定在所属 `form` 或 `dialog` 容器内再定位。
- **明细行破坏**：局部填写 `items` 时，只新增/修改工作簿里出现的 `line_no`，不要误删页面上原本存在的其他明细行。
- **页面直接打印日志**：禁止在 `page.ts` 里 `console.log` 业务数据，统一通过 `progress()` 上报以便 `createRedactor` 统一脱敏。
