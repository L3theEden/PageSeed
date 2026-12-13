# 独立验收 · INCOMPLETE

2026-12-13T17:57:49.738Z

通过 1，差异 0，待核实 1，跳过 1

| 字段 | 行号 | 依据 | 来源 | 适用性 | 预期 | 读回 | 结论 | 原因 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| count |  | aggregate | persisted | applicable | 2 | 2 | PASS | 与独立预期一致 |
| total |  | aggregate | persisted | applicable | 无证据 | 5 | INCOMPLETE | 缺少独立预期 |
| items.quantity | 3 | aggregate | persisted | disabled | 无证据 | 无证据 | SKIP | 当前阶段或规则不适用 |
