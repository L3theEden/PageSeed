import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import {
  calendarDateValue, ensureDetailRowByKey, fileValue, normalizeSpaces, radioGroupValue, richTextValue,
} from '../src/core/controls/form.ts';

test('单选组精确匹配且重复选择不会重复触发控件，歧义错误不显示选项名', async ({ page }) => {
  const name = '合成业务选项';
  await page.setContent(`
    <fieldset id="group">
      <legend>处理选择</legend>
      <label id="target"><input type="radio" name="status" data-changes="0">${name}</label>
      <label><input type="radio" name="status" checked>${name}备选</label>
    </fieldset>
    <fieldset><legend>另一组</legend><label><input type="radio" name="elsewhere">${name}</label></fieldset>
    <script>
      document.querySelector('#target input').addEventListener('change', event => {
        event.target.dataset.changes = String(Number(event.target.dataset.changes) + 1);
      });
    </script>
  `);
  const group = page.getByRole('group', { name: '处理选择' });
  await radioGroupValue(group, name);
  await radioGroupValue(group, name);
  const option = group.getByRole('radio', { name, exact: true });
  await expect(option).toBeChecked();
  await expect(option).toHaveAttribute('data-changes', '1');
  await expect(page.getByRole('group', { name: '另一组' }).getByRole('radio')).not.toBeChecked();
  await expect(radioGroupValue(page.getByRole('group'), name)).rejects.toThrow('控件定位命中 2 项');
  await page.locator('#target').evaluate(label => label.after(label.cloneNode(true)));
  await expect(radioGroupValue(group, name)).rejects.toThrow(/^控件定位命中 2 项，请收窄单选项的定位范围。$/);
});

test('文件原语支持隐藏 input、上传回显和清空，错误不显示本机路径', async ({ page }, info) => {
  const filePath = info.outputPath('合成敏感附件.txt');
  await writeFile(filePath, '测试附件');
  await page.setContent(`
    <input id="attachment" type="file" hidden>
    <input id="secondary" type="file" hidden>
    <input id="text">
    <output id="selected"></output>
    <script>
      document.querySelector('#attachment').addEventListener('change', event => {
        document.querySelector('#selected').textContent = event.target.files[0]?.name ?? '';
      });
    </script>
  `);
  const file = page.locator('#attachment');
  const selected = page.locator('#selected');
  await fileValue(file, filePath, { verify: () => expect(selected).toHaveText(basename(filePath)) });
  await fileValue(file, null);
  await expect(selected).toBeEmpty();
  await fileValue(file, filePath);
  await expect(selected).toHaveText(basename(filePath));
  await expect(fileValue(page.locator('input[type=file]'), filePath)).rejects.toThrow('控件定位命中 2 项');
  await expect(fileValue(page.locator('#text'), filePath)).rejects.toThrow('上传控件必须为 input');
  await expect(fileValue(file, `${filePath}.missing`)).rejects.toThrow(/^文件上传或清空失败，请核查附件是否可读与控件状态。$/);
  await expect(fileValue(file, filePath, { verify: async () => { throw new Error(filePath); } })).rejects.toThrow(/^文件上传或清空后的状态校验失败。$/);
});

test('富文本按纯文本写入和归一化回读，支持清空并拦截可见编辑器歧义', async ({ page }) => {
  await page.setContent(`
    <div contenteditable="true" role="textbox" id="editor">已有内容</div>
    <div contenteditable="true" role="textbox" id="template" hidden>保留模板</div>
    <textarea role="textbox" id="native"></textarea>
  `);
  const editor = page.locator('[contenteditable=true]');
  const active = page.locator('#editor');
  await richTextValue(editor, '  <b>仅写文本</b>\n第二行  ');
  await expect(active).toContainText('<b>仅写文本</b>');
  await expect(active.locator('b')).toHaveCount(0);
  await expect(page.locator('#template')).toHaveText('保留模板');
  await active.evaluate(element => element.addEventListener('input', () => {
    element.textContent = element.textContent!.toUpperCase();
  }));
  await richTextValue(editor, 'example  text', 4000, value => normalizeSpaces(value).toLowerCase());
  await expect(active).toHaveText('EXAMPLE TEXT');
  await richTextValue(editor, null);
  await expect(active).toBeEmpty();
  await richTextValue(page.locator('#native'), '原生文本区');
  await expect(page.locator('#native')).toHaveValue('原生文本区');
  await expect(richTextValue(editor, '合成敏感文案', 150, () => { throw new Error('合成敏感文案'); })).rejects.toThrow(/^富文本填写或回读校验失败。$/);
  await page.locator('#template').evaluate(element => { (element as HTMLElement).hidden = false; });
  await expect(richTextValue(editor, '不应写入')).rejects.toThrow('控件定位命中 2 项');
  await expect(active).toBeEmpty();
});

test('非原生日历校验日期、唯一面板和最终显示，按适配回调清空', async ({ page }) => {
  await page.setContent(`
    <button id="open">选择日期</button>
    <button id="clear">清空</button>
    <output id="displayed"></output>
    <section class="calendar" hidden><button>2028-02-29</button></section>
    <section class="calendar" id="extra" hidden><button>2028-02-29</button></section>
    <script>
      const [calendar] = document.querySelectorAll('.calendar');
      const display = document.querySelector('#displayed');
      document.querySelector('#open').onclick = () => setTimeout(() => calendar.hidden = false, 40);
      document.querySelector('#clear').onclick = () => display.textContent = '';
      calendar.querySelector('button').onclick = (event) => {
        display.textContent = event.target.textContent;
        setTimeout(() => calendar.hidden = true, 40);
      };
    </script>
  `);
  const trigger = page.locator('#open');
  const panel = page.locator('.calendar');
  const displayed = page.locator('#displayed');
  const hooks = {
    panel, selectDate: (scope: Locator, day: string) => scope.getByRole('button', { name: day, exact: true }).click(),
    readDisplayed: () => displayed.innerText(), clear: () => page.locator('#clear').click(),
  };
  await expect(calendarDateValue(trigger, '2025-02-29', hooks)).rejects.toThrow(/^日期应为有效的 YYYY-MM-DD。$/);
  await expect(calendarDateValue(trigger, '0000-01-01', hooks)).rejects.toThrow(/^日期应为有效的 YYYY-MM-DD。$/);
  await expect(panel.filter({ visible: true })).toHaveCount(0);
  await calendarDateValue(trigger, '2028-02-29', hooks);
  await expect(displayed).toHaveText('2028-02-29');
  await expect(panel.filter({ visible: true })).toHaveCount(0);
  await expect(calendarDateValue(trigger, null, { ...hooks, clear: undefined })).rejects.toThrow('未配置清空');
  await calendarDateValue(trigger, null, hooks);
  await expect(displayed).toBeEmpty();
  await expect(calendarDateValue(trigger, '2028-02-29', { ...hooks, readDisplayed: async () => '合成日期回读值' }, 850))
    .rejects.toThrow(/^日历显示日期回读校验失败。$/);
  await page.locator('#extra').evaluate(extra => {
    const trigger = document.querySelector('#open')!;
    trigger.addEventListener('click', () => setTimeout(() => { (extra as HTMLElement).hidden = false; }, 40));
  });
  await expect(calendarDateValue(trigger, '2028-02-29', hooks)).rejects.toThrow('控件定位命中 2 项');
});

test('业务键明细行复用已有行，异步新增后回读并拒绝同键重复', async ({ page }) => {
  await page.setContent(`
    <button id="insert">添加</button>
    <section id="details"><div data-key="existing">旧行</div></section>
    <section id="other"><div data-key="existing">同键的其他表</div></section>
    <script>
      document.querySelector('#insert').onclick = () => setTimeout(() => {
        const row = document.createElement('div');
        row.dataset.key = 'new-key';
        row.textContent = '新行';
        document.querySelector('#details').append(row);
      }, 50);
    </script>
  `);
  const container = page.locator('#details');
  const byKey = (key: string) => (scope: Locator) => scope.locator(`[data-key="${key}"]`);
  let insertions = 0;
  const insert = async () => { insertions++; await page.locator('#insert').click(); };
  await expect(await ensureDetailRowByKey(container, byKey('existing'), insert)).toHaveText('旧行');
  expect(insertions).toBe(0);
  await expect(await ensureDetailRowByKey(container, byKey('new-key'), insert)).toHaveText('新行');
  expect(insertions).toBe(1);
  await page.locator('#details [data-key="new-key"]').evaluate(row => row.after(row.cloneNode(true)));
  await expect(ensureDetailRowByKey(container, byKey('new-key'), insert)).rejects.toThrow('控件定位命中 2 项');
  await expect(ensureDetailRowByKey(page.locator('section'), byKey('new-key'), insert)).rejects.toThrow('控件定位命中 2 项');
  expect(insertions).toBe(1);
});
