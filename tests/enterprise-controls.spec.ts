import { expect, test } from '@playwright/test';
import {
  checkboxGroupValue, chooseCascade, choosePortalOption, drawerControl, inFrame, switchValue, textValue,
} from '../src/core/controls/form.ts';

test('Portal 远程搜索等待可见结果，验证选中属性并拒绝重名选项', async ({ page }) => {
  await page.setContent(`
    <form><button type="button" data-result="">选择地区</button></form>
    <section data-portal hidden><div role="option">北京</div></section>
    <section data-portal hidden>
      <input aria-label="检索地区">
      <div role="listbox"></div>
    </section>
    <script>
      const trigger = document.querySelector('button');
      const search = document.querySelector('input');
      const portal = search.parentElement;
      const results = portal.querySelector('[role=listbox]');
      trigger.onclick = () => { portal.hidden = false; };
      search.oninput = () => {
        results.replaceChildren();
        const labels = search.value === '重名' ? ['重名', '重名'] : ['北京', '北京市郊'];
        setTimeout(() => labels.forEach((label, index) => {
          const option = document.createElement('button');
          option.setAttribute('role', 'option');
          option.textContent = label;
          option.onclick = () => { trigger.dataset.result = 'region-' + index; portal.hidden = true; };
          results.append(option);
        }), 40);
      };
    </script>
  `);
  const trigger = page.getByRole('button', { name: '选择地区' });
  const panels = page.locator('[data-portal]');
  const control = page.getByRole('textbox', { name: '检索地区' });
  const selected = { kind: 'attribute', control: trigger, attribute: 'data-result', value: 'region-0' } as const;
  await choosePortalOption(trigger, panels, '北京', { search: { control, value: '北' }, selected });
  await expect(trigger).toHaveAttribute('data-result', 'region-0');
  await expect(panels.filter({ visible: true })).toHaveCount(0);

  await expect(choosePortalOption(trigger, panels, '重名', {
    search: { control, value: '重名' }, selected: { ...selected, value: 'changed' }, timeoutMs: 350,
  })).rejects.toThrow('控件定位命中 2 项');
  await expect(trigger).toHaveAttribute('data-result', 'region-0');
});

test('级联选择等待异步面板并校验最终路径', async ({ page }) => {
  await page.setContent(`
    <button>选择部门</button>
    <output id="selected">未选择</output>
    <section id="departments" hidden><button role="option">工程部</button></section>
    <section id="teams" hidden><button role="option">平台组</button></section>
    <script>
      const departments = document.querySelector('#departments');
      const teams = document.querySelector('#teams');
      document.querySelector('body > button').onclick = () => {
        setTimeout(() => departments.hidden = false, 40);
      };
      departments.querySelector('button').onclick = () => {
        setTimeout(() => teams.hidden = false, 40);
      };
      teams.querySelector('button').onclick = () => {
        document.querySelector('#selected').textContent = '工程部 / 平台组';
        departments.hidden = true;
        teams.hidden = true;
      };
    </script>
  `);
  const trigger = page.getByRole('button', { name: '选择部门' });
  const selected = { kind: 'text', control: page.locator('#selected'), value: '工程部 / 平台组' } as const;
  await expect(chooseCascade(trigger, [], selected)).rejects.toThrow('至少需要一级');
  await expect(page.locator('#departments')).toBeHidden();
  await chooseCascade(trigger, [
    { panel: page.locator('#departments'), name: '工程部' },
    { panel: page.locator('#teams'), name: '平台组' },
  ], selected);
  await expect(selected.control).toHaveText('工程部 / 平台组');
});

test('开关幂等，复选组先验证选项并精确更新已声明的状态', async ({ page }) => {
  await page.setContent(`
    <button role="switch" aria-checked="false" data-clicks="0">启用提醒</button>
    <fieldset>
      <legend>通知渠道</legend>
      <label><input type="checkbox">邮件</label>
      <label><input type="checkbox" checked>短信</label>
      <label><input type="checkbox" checked>其他</label>
    </fieldset>
    <label><input type="checkbox" checked>短信</label>
    <script>
      const control = document.querySelector('[role=switch]');
      control.onclick = () => {
        control.setAttribute('aria-checked', String(control.getAttribute('aria-checked') === 'false'));
        control.dataset.clicks = String(Number(control.dataset.clicks) + 1);
      };
    </script>
  `);
  const control = page.getByRole('switch', { name: '启用提醒' });
  await switchValue(control, true);
  await switchValue(control, true);
  await expect(control).toHaveAttribute('data-clicks', '1');
  await switchValue(control, false);
  await expect(control).toHaveAttribute('aria-checked', 'false');

  const group = page.getByRole('group', { name: '通知渠道' });
  await expect(checkboxGroupValue(group, { options: ['邮件'], selected: ['短信'] })).rejects.toThrow('必须属于');
  const email = group.getByRole('checkbox', { name: '邮件' });
  await expect(email).not.toBeChecked();
  await checkboxGroupValue(group, { options: ['邮件', '短信'], selected: ['邮件'] });
  await expect(email).toBeChecked();
  await expect(group.getByRole('checkbox', { name: '短信' })).not.toBeChecked();
  await expect(group.getByRole('checkbox', { name: '其他' })).toBeChecked();
  await expect(page.locator('body > label').getByRole('checkbox', { name: '短信' })).toBeChecked();
  await checkboxGroupValue(group, { options: ['邮件', '短信'], selected: [] });
  await expect(email).not.toBeChecked();
  await expect(checkboxGroupValue(group, { options: ['邮件', '缺失'], selected: ['邮件'] }, 200)).rejects.toThrow();
  await expect(email).not.toBeChecked();
});

test('在唯一的同源 iframe 中定位可见抽屉并排除同名页面控件', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/health`);
  await page.setContent(`
    <section role="dialog" aria-label="编辑档案"><label>编号 <input value="页面外层"></label></section>
    <iframe class="embedded" title="档案系统" srcdoc="
      <button onclick='document.querySelector(&quot;[data-drawer]&quot;).hidden = false'>打开抽屉</button>
      <section role='dialog' aria-label='编辑档案' data-drawer hidden><label>编号 <input></label></section>
      <section role='dialog' aria-label='编辑档案' hidden><label>编号 <input value='隐藏模板'></label></section>
    "></iframe>
    <iframe class="embedded" title="隔离预览" sandbox srcdoc="<p>其他来源</p>"></iframe>
  `);
  const embedded = await inFrame(page.getByTitle('档案系统'));
  await embedded.getByRole('button', { name: '打开抽屉' }).click();
  const drawer = await drawerControl(embedded, '编辑档案');
  const code = drawer.getByRole('textbox', { name: '编号' });
  await textValue(code, '000667');
  await expect(code).toHaveValue('000667');
  await expect(page.getByRole('textbox', { name: '编号' })).toHaveValue('页面外层');
  await expect(inFrame(page.locator('.embedded'), 200)).rejects.toThrow('控件定位命中 2 项');
  await expect(inFrame(page.getByTitle('隔离预览'))).rejects.toThrow('iframe 与目标页来源不同');
});
