# 内部系统接入模板

先准备已授权测试环境的入口、可访问的执行机、测试角色与登录方式、两个页面及脱敏数据。确认编号和日期类型、枚举及联动、真实业务 ID 与读回条件，以及自动保存、通知、审批等提交副作用。写入和负向场景使用允许操作的测试数据。

## 配置和登录

1. 将 `config/environments.example.json` 复制为 `config/environments.local.json`。填入已获授权的环境 URL 和业务时区。
2. `manualLogin: true` 时，Fill 和 Seed 都会打开一个专用窗口。完成登录后回到终端按 Enter，模块会在同一会话打开业务页。核实真实 SSO、MFA、VPN、证书、角色隔离和会话过期。
3. 已有获准复用的 Playwright storage state 时可配置 `storageState: ".auth/internal-uat.json"`。例如在已获准浏览器会话用 Playwright codegen 的 `--save-storage` 生成。文件路径从仓库根目录解析。密码、Cookie 与认证文件留在本机，分享任何 trace 或截图前检查内容。先实测账号状态可以恢复，再用于自动回归。

## 新增模块

在 `src/systems/internal/` 新建 `AGENTS.md` 和模块目录。先用授权页面或团队文档核对入口、就绪标记与定位器。参考 `profile/` 的简单字段和 `delivery/` 的异步控件。下面是可复制的局部填写模板，入口与 test ID 需换成实际测试契约。

```ts
// src/systems/internal/modules/basic/schema.ts
import type { WorkbookSchema } from '../../../../core/workbook.ts';
export const schema = {
  moduleId: 'basic', version: 1, fields: { business_code: 'text' },
} as const satisfies WorkbookSchema;
```

```ts
// src/systems/internal/modules/basic/page.ts
import { expect } from '@playwright/test';
import type { PageModule } from '../../../../core/module.ts';
import { schema } from './schema.ts';

export const basicModule: PageModule = {
  schema,
  autoSaveNotice: '上线前填入经环境验证的自动保存与联动行为。',
  async open(page, environment) {
    await page.goto(new URL('/confirmed-form-route', environment.baseUrl).href);
    await expect(page.getByRole('heading', { name: 'Confirmed form title', exact: true })).toBeVisible();
  },
  async fill(page, data, progress) {
    const value = data.values.business_code;
    if (value === undefined) return;
    if (value !== null && typeof value !== 'string') throw new Error('business_code 应为文本');
    const field = page.getByTestId('confirmed-business-code');
    progress('basic.fill.business_code');
    await field.fill(value ?? '');
    await expect(field).toHaveValue(value ?? '');
  },
};
```

在 `src/systems/registry.ts` 注册系统和模块，复制一个样例工作簿，把 `meta` 的模块名与版本、`data` 的字段键和样例值更新为新契约。实际访问前先跑 `validate`，然后用两条代表性数据验证 Fill 接手。

```bash
npm run ps -- validate --system internal --env uat --config config/environments.local.json --module basic --data data/internal-basic.xlsx --case UAT_001
npm run ps -- fill --system internal --env uat --config config/environments.local.json --module basic --data data/internal-basic.xlsx --case UAT_001
```

只对已确认的保存路径实现 `seed`，在点击前记录能独立查询的键。为成功、明确拒绝和结果未知分别处理。用 Playwright Test 重用两个模块，以已授权的只读接口或详情页核验结果，并断言一个实际业务错误。测试入口先依据真实系统的认证、数据隔离和清理约定配置。
