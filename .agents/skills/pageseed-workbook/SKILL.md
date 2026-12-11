---
name: pageseed-workbook
description: Design, generate, validate, maintain, and capture PageSeed Excel (.xlsx) workbooks and schemas. Use when creating or upgrading workbook templates, debugging Excel cell parsing errors (leading zeros, __CLEAR__, placeholders, invisible whitespace, RichText), or capturing live web form values into Excel cases.
---

# PageSeed Excel 数据契约与模板工作流

管理 PageSeed 的单一业务数据源（`.xlsx`）与 `WorkbookSchema` 契约，覆盖模板生成、校验排错及页面反向采值。

## 核心规则

1. **官方工具链**：日常维护应使用 **Microsoft Excel** 编辑由 `pageseed template init` 生成的 `.xlsx` 模板；第三方表格导出兼容问题需单独核查并保留原文件只读验证。
2. **数据与代码分离**：样例放 `data/<module>.xlsx` 或 `data/<system>/<module>.xlsx`（必须脱敏）；个人/本机真实业务用例使用受忽略的 `*.local.xlsx` 或放到 `output/`，不要把真实业务数据提交 Git。
3. **单一数据源方向**：`ps capture` 是从页面到工作簿的**单向**采值，不做 Excel 与网页的双向实时同步；敏感字段在采值时会被自动跳过。

## 常用指令链

### 1. 生成与核对模板
```bash
npm run ps -- template init --system <sys> --module <mod> --out output/<mod>.xlsx
npm run ps -- template check --system <sys> --module <mod> --data <xlsx>
npm run ps -- template upgrade --system <sys> --module <mod> --from <old.xlsx> --out <new.xlsx>
```
- `template init` 会自动生成 `meta`、`data`、明细工作表（旧版 `items` 及/或 `details` 中声明的多个具名明细表）、`help` 页及文本 `@` 格式和枚举下拉验证。
- `template check` 会比对 `module_id`、`template_version` 与主表及全部明细表列名差异（不修改原工作簿）。
- `template upgrade` 按稳定字段键迁移主表、既有 `items` 与全部 `details` 工作表到新文件，废弃列与退役明细表原值归档到 `help` 页。检查新增与废弃列告警后执行 `validate`。

### 2. 离线全表校验与用例预览
```bash
npm run ps -- cases --system <sys> --module <mod> --data <xlsx>
npm run ps -- validate --system <sys> --module <mod> --env <env> --data <xlsx> --case <case_id>
npm run ps -- seed --system <sys> --module <mod> --env <env> --data <xlsx> --case <case_id> --dry-run
```
- `validate` 离线执行、默认不写 `output/runs/`，一次汇总所有工作表与单元格坐标的中文错误，并执行模块的 `validateCase` 条件冲突校验（允许局部草稿留空）；`seed --dry-run` 会进一步合并检查静态与条件必填项。
- 指向 `sensitive: true` 字段的校验报错会自动脱敏，不会泄露单元格明文。

### 3. 从已手填页面反向采值
```bash
# 新建工作簿
npm run ps -- capture --url <目标URL> --case <新case_id> --case-name '<中文说明>' --out output/cap.xlsx

# 非破坏性原子追加到现有兼容工作簿（同时写入 data、items 及全部 details 表，禁止重复 case_id）
npm run ps -- capture --url <目标URL> --case <新case_id> --append data/<sys>/<mod>.local.xlsx
```

## 工作簿字段语义与常见排错

| 场景 | 正确写法 / 处置方式 |
| --- | --- |
| **保留前导零编号** | 列在 schema 中为 `kind: 'text'`，单元格设文本格式（`@`），不要填成纯数字 |
| **跳过 vs 清空** | 留空或省略列 = **跳过**不改页面；填写 `__CLEAR__` = **显式清空**；写字面量 `__CLEAR__` 用 `\__CLEAR__` 转义 |
| **零与布尔值** | 数字 `0` 与布尔 `false` / `FALSE` 会真实填入页面，不会被当成空白跳过 |
| **多明细表（`details`）与草稿行** | `items` 与 `details` 中各具名明细表均用 `case_id` 关联主表，每张表内同一用例 `line_no` 为唯一正整数；表名禁止与 `meta`/`data`/`help`/`items` 冲突且须符合 Excel 表名规范（≤31 字符、无非法符号）。主表 `enabled=FALSE` 自动停用全部关联明细（仍禁止公式与 Excel 错误值） |
| **条件题冲突与必填** | 模块使用 `defineWorkbookSchema(base, validateCase)` 时，选了否定选项却填了子字段会在 `validate`/`fill` 即被拦截；选了肯定选项漏填子字段会在 `seed` / `seed --dry-run` 被拦截并标出对应主表或明细行号 |
| **日期与时间** | 纯日期填 `YYYY-MM-DD` 或 Excel 原生纯日期；时间点用带秒和明确时区偏移的 ISO 文本（如 `2026-12-10T09:30:00+08:00`） |
| **动态占位符** | 支持 `{{run.id}}`、`{{today}}`、`{{today+3d}}`、`{{today-1d}}`（按环境 `timeZone` 计算） |
| **多选与附件** | `multi` 用英文分号 `;` 分隔；`file` 路径相对于工作簿所在目录解析且文件必须真实存在 |
| **不可见空白/富文本** | 从飞书/邮件粘贴后报错 `U+200B`/`U+FEFF`/`U+00A0` 或 RichText/超链接：按错误报告的单元格坐标用纯文本重新粘贴，移除超链接后重试 |
