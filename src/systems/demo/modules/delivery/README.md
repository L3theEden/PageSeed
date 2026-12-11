# 配送申请模块

`delivery` 打开本地演示的 `/delivery/new`。页面初始国家和城市为 US / NYC，用来验证切换国家时页面自动清空旧城市。国家和城市是自定义组合框，选项由演示服务异步返回。两条 `data/demo/delivery.xlsx` 样例可独立填入。人工保存或跨模块 E2E 提交时，`profile_id` 必须指向演示服务已存在的档案。

| 字段 | 值与行为 |
| --- | --- |
| `profile_id` | 档案 ID，按 Excel 文本维护，可保留前导零。 |
| `country` | `US` 或 `CA`。 |
| `city` | US 支持 `NYC`、`SEA`，CA 支持 `TOR`、`VAN`。只填城市时必须有已选国家。 |
| `scheduled_at` | 含 `Z` 或明确 UTC 偏移的文本时间点，如 `2026-12-10T09:30:00+08:00`。页面和详情用 UTC ISO 格式表示同一时刻。 |
| `instructions` | 配送备注，空白保留页面值，`__CLEAR__` 清空。 |

改变国家时，模块等到页面清空旧城市并报告变更。有旧城且未提供新城市时，模块停止后续填写。可补填匹配的城市，或提供 `__CLEAR__` 明确保留空白草稿。清空国家也会清空城市。单独填其他字段会保留国家和城市。

Fill 会校验目标字段实值并将可操作页面交回给人。演示仅在 `Save delivery` 时保存。E2E 使用 `submitDelivery` 取得服务端 ID，再使用 `readDelivery` 断言详情。响应不明时按档案 ID 和预约时间核对，避免重复提交。

调整组合框时，先查看 `schema.ts` 的业务代码与 `page.ts` 的选择顺序。用 `npx playwright test tests/delivery.spec.ts` 检查两个样例和联动中断。
