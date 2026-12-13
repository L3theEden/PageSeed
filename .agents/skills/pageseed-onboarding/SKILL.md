---
name: pageseed-onboarding
description: 将新系统或陌生表单接入 PageSeed 时使用。核实授权来源、页面身份、同路径选路和字段联动，生成并验证独立的页面模块与场景。
---

# PageSeed 页面接入

先读仓库 `AGENTS.md`、`docs/internal-adapter.md` 和目标系统约定。修改已有模块时读模块说明、schema、页面和相关测试。新系统用 `ps scaffold` 独立创建，保留显式注册。演示系统只放合成样例。

1. 用 `doctor` 确认已授权环境，按约定登录或附着。对已打开的页面先用 `probe` 取结构，核实真实角色、对象、自动保存、联动、材料归属和验收来源。
2. 按[页面接入检查单](references/page-module-checklist.md)选择路由和字段声明，先实现 Level 1 附着填表。通过错页、换行、补空保护测试后，再交付 Level 2 只读采值与模板维护。
3. 仅在允许提交、能查重和独立读回时实现 Level 3。默认场景首步为 Fill。未知结果先查原记录，验收失败停止交接。

页面规则放到独立适配层，业务输入留在 Excel。记录实际验证的角色、读写次数、证据和未覆盖条件。
