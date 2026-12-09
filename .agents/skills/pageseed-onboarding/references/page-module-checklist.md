# PageModule 接口与控件检查清单

对照参考实现：`src/systems/demo/modules/order/schema.ts`、`src/systems/demo/modules/order/page.ts`、`src/core/module.ts`。

## 1. `schema.ts` 字段定义检查

- [ ] `moduleId` 与注册表中的模块名一致，`version` 从 `1` 起步；
- [ ] 需要保留前导零的编号（如工号、单号、物料号）设为 `kind: 'text'`，不要用 `number`；
- [ ] `enum` 提供稳定的 `code`、`label` 与常用 `aliases`（中英文别名），必要时设 `clearable: false`；
- [ ] 仅在造数提交时必填的字段设 `requiredForSeed: true`（局部 `fill` 仍允许留空跳过）；
- [ ] 一对多子表放在 `items.fields`，默认通过正整数 `line_no` 与主表 `case_id` 关联；
- [ ] 身份证、手机号、地址备注、账号等隐私或业务敏感字段标记 `sensitive: true`。

## 2. `page.ts` 分级实现检查

### Level 1（附着填表）
- [ ] `dataFile` 指向默认脱敏样例路径（如有）；
- [ ] `urlPatterns` 填写准确路径或通配（如 `'/order/new'`、`'/order/*/edit'`、`'/apply/**'`）；
- [ ] `autoSaveNotice` 如实写明页面是否自动保存或何时写入服务端；
- [ ] `assertReady(page)` 只验证当前页可见就绪标记，不调用 `page.goto()`；
- [ ] `fill(page, data, progress)` 对 `undefined` 字段跳过，支持 `null`（Excel 中 `__CLEAR__`）清空，优先复用 `src/core/controls/form.ts` 导出的通用原语（`unique`、`textValue`、`chooseAsync`、`choosePortalOption`、`chooseCascade`、`switchValue`、`checkboxGroupValue`、`drawerControl`、`inFrame`、`ensureDetailRow` 等；其中 `inFrame` 仅支持与主页面同源的 iframe）；
- [ ] `readValues(page)` 读取主表（及 `items` 明细数组，每行带 `line_no`）实值，保证 `--only-empty` 和填写前后对照生效。

### Level 2（契约采值与安全）
- [ ] `fill` 中每个字段写入前后触发 `progress(step, undefined, { field, lineNo, stage: 'started' | 'verified' })`，确保失败时可生成精准 `--only` 续填命令；
- [ ] `fieldLocator(page, field, lineNo)` 返回对应控件 Locator，支撑页面内临时高亮；
- [ ] `fillEffects` 声明父字段变更会连带清空的子字段（例如 `{ country: ['city'] }`），防止 `--only-empty` 或局部填写误留脏关联值；
- [ ] `readValidationErrors(page)` 扫描表单可见校验提示（可复用 `visibleAlerts`）；
- [ ] 金额、去空格等失焦格式化控件使用 `textValue(control, value, normalizeMoney)` 或自定义归一化器。

### Level 3（确定性造数与回归）
- [ ] `open(page, environment, params)` 使用 `navigate(page, url, environment)` 完成托管导航；
- [ ] `seed(page, data, progress)` 先调 `assertSeedInput(data, schema)` 校验必填项；
- [ ] 提交前记录唯一查询键（`correlation_ref` 或业务前缀），提交后按真实只读途径读回业务记录并核对字段；
- [ ] 严格返回三态之一：`{ status: 'created', businessId, evidence }`、`{ status: 'rejected', reason }` 或 `{ status: 'unknown', reason, lookup }`。严禁在结果未知时盲目重试提交。

## 3. 常见避坑

- **多匹配歧义**：`unique(control)` 在命中超过 1 个元素时会立即报错，需先限定在所属 `form` 或 `dialog` 容器内再定位。
- **明细行破坏**：局部填写 `items` 时，只新增/修改工作簿里出现的 `line_no`，不要误删页面上原本存在的其他明细行。
- **页面直接打印日志**：禁止在 `page.ts` 里 `console.log` 业务数据，统一通过 `progress()` 上报以便 `createRedactor` 统一脱敏。
