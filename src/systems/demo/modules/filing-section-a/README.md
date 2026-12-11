# 动态章节 A `filing-section-a`

入口是 `/filing/<filing_id>/section/a`。托管执行用 `--param filing_id=<编号>`。须先启用章节 A。启用模拟登录后，页面要求 `dept-a` 角色。

- `has_external_party` 选 `YES` 时展开名称、日历、富文本和文件控件。选 `NO` 会清空这四项。正式保存要求填写展开的字段，局部草稿允许留空。
- `members` 与 `attachments` 分别按 `line_no` 更新对应工作表的明细。参与人编号用 Excel 文本保留前导零。材料备注及文件字段标记为敏感，采值时跳过。
- `FILING_SECTION_A_001` 使用仓库内 `data/demo/filing-example.txt`。文件路径由工作簿所在目录解析。靶场只保存文件名。

页面支持人工点击 `Save draft`，造数点击 `Save section A`。保存后按申报编号读取本次提交关联号、章节状态和明细。出现未知结果时先查原单。
