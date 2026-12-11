# 申报章节配置 `filing-admin`

入口是 `/filing/<filing_id>/admin`，托管执行用 `--param filing_id=<编号>`。启用模拟登录后，页面要求 `admin` 角色。`section_a` 和 `section_b` 是二态开关，使用 Excel 布尔值。点击 `Save sections` 后才更新已启用的章节。

| 样例 | 启用章节 |
| --- | --- |
| `FILING_ADMIN_A` | A |
| `FILING_ADMIN_B` | B |
| `FILING_ADMIN_BOTH` | A 和 B |
| `FILING_ADMIN_NONE` | 无 |

造数读取申报记录，核对本次提交关联号和服务端已启用的章节。场景据此决定后续运行哪些页面。
