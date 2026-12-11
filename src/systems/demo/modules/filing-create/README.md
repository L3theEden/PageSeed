# 申报主单 `filing-create`

入口是 `/filing/new`。填写 `title` 和分类 `category`（`GENERAL` 或 `SPECIAL`），可为人工草稿填写 `correlation_ref`。选择字段和编辑文本保持在页面上，点击 `Create filing` 后才生成申报编号。

样例 `FILING_CREATE_001` 位于 `data/demo/filing-create.xlsx`。造数提交前分配唯一关联号，通过只读查询定位单据，再用实际编号读回标题、分类及 `DRAFT` 状态。场景将该编号传给章节配置页。回执不明确时按原关联号查询，只有查询与预期一致才确认成功。
