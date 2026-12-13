# 模板迁移、附件与预览

## 只读本地预览

下面每行是传给 `npm run ps --` 的参数数组。先看 `list` 给出的 `dataFile`、`templateVersion` 与 `seed`。模板结构检查不覆盖条件必填。`cases` 列出启用用例，按每个 `caseId` 运行 `validate --case`。`--only-empty` 预览只能列候选，实际保护依赖页面实值。只有 `seed: true` 的模块才做独立 Seed 预检。

```json
[
  ["list", "--system", "demo", "--json"],
  ["template", "check", "--system", "demo", "--module", "profile", "--data", "data/demo/profile.xlsx"],
  ["cases", "--system", "demo", "--env", "local", "--module", "profile", "--json"],
  ["validate", "--system", "demo", "--env", "local", "--module", "profile", "--case", "PROFILE_001", "--json"],
  ["fill", "--system", "demo", "--env", "local", "--module", "profile", "--case", "PROFILE_001", "--only", "allowance,active", "--dry-run", "--json"],
  ["seed", "--system", "demo", "--env", "local", "--module", "profile", "--case", "PROFILE_001", "--dry-run", "--json"]
]
```

`PROFILE_001` 的津贴是数字零，有效标志是布尔假，二者都需要保留。`PROFILE_LITERAL` 是只填草稿，提交预检会报告静态必填缺失。不要使用 `validate --all`。

## 表格变化

- 先保留原件和未知自定义页，诊断或移除自定义页只在副本中操作。`template upgrade` 按字段键另存，新增列留空。退役列和明细原值可能进入 `help`。输出文件与原件不能为同一文件的别名。
- 文本编号使用文本格式，日期用纯日期，时间点写明偏移。留空表示跳过，`__CLEAR__` 表示按契约清空，`\__CLEAR__` 写入字面文本。公式、错误值、超链接、富文本和不可见空白需要按单元格提示处理。
- `items` 和具名明细都用 `case_id` 关联，每张表内使用唯一正整数 `line_no`。保留原始行号。跨目录升级后核实相对附件路径仍指向同一材料。核对允许目录、内容、目标、行号、最终可读性，上传前再查内容。避免仅凭同名文件或选择框判定已经保存。

## 采值与续填

`capture` 只读同一已打开对象，`--out` 新建，`--append` 只向兼容表追加唯一用例。核对 `omittedSensitive` 与 `omittedFields`。例如 `members[5].attachment` 对应第 5 号业务行。仅含敏感值的行可能整行省略，应按实际写入行数检查。采值结果仍需逐条校验。

仅 `--only-empty` 启用已有值保护。`--only` 和 `--skip` 互斥且只筛主表，前者排除全部明细，后者保留明细。定位列不可显式选择。失败先核对已验证字段、失败位置和剩余行，附着保留原页，托管重开会进入新表单。网址含私有参数时核对后用 `--url-clip`。临时覆写、导航参数和本机路径需重新确认。
