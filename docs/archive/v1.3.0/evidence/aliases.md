# 独立验收 · FAIL

2026-12-13T17:57:49.742Z

通过 2，差异 1，待核实 1，跳过 0

| 字段 | 行号 | 依据 | 来源 | 适用性 | 预期 | 读回 | 结论 | 原因 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| status |  | workbook | persisted | applicable | 值1 | 值1 | PASS | 与独立预期一致 |
| members.name | 2 | archive | persisted | applicable | 值2 | 无证据 | INCOMPLETE | 缺少持久化读回 |
| members.name | 2 | archive | persisted | applicable | 值2 | 值3 | FAIL | 读回与预期不符 |
| members.name | 2 | archive | persisted | applicable | 值2 | 值2 | PASS | 与独立预期一致 |
