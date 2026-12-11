# 同源章节 B `filing-section-b`

入口是 `/filing/<filing_id>/section/b`。托管执行用 `--param filing_id=<编号>`。须先启用章节 B。启用模拟登录后，页面要求 `dept-b` 角色。

表单位于同源 iframe 内。`show_notes` 选 `YES` 打开 `secondary_notes`，选 `NO` 清空说明。局部填写前，可先在页面打开需要补填的分支。`FILING_SECTION_B_001` 在 `data/demo/filing-section-b.xlsx`。

只有点击 `Save section B` 才提交。造数按申报编号读取本次提交关联号和章节 B 数据，再确认成功。
