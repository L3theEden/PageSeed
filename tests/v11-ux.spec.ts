import { execFile } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { TestInfo } from '@playwright/test';

const cliPath = resolve('src/cli.ts');
const profileData = resolve('data/demo/profile.xlsx');
const execute = promisify(execFile);

async function attachedProfile(info: TestInfo, baseURL: string) {
  const { chromium } = await import('@playwright/test');
  const cwd = info.outputPath();
  const context = await chromium.launchPersistentContext(info.outputPath('cdp-profile'), { args: ['--remote-debugging-port=0'] });
  const [port] = (await readFile(info.outputPath('cdp-profile', 'DevToolsActivePort'), 'utf8')).split('\n');
  const url = baseURL + '/profile/new';
  const config = info.outputPath('environment.json');
  await writeFile(config, JSON.stringify({ demo: { local: {
    baseUrl: baseURL, timeZone: 'Asia/Shanghai', cdpUrl: `http://127.0.0.1:${port}`,
  } } }));
  const page = context.pages()[0]!;
  await page.goto(url);
  const cli = async (...args: string[]) => {
    try {
      const result = await execute(process.execPath, [cliPath, ...args], { cwd, timeout: 12_000 });
      return { ...result, code: 0 };
    } catch (error) {
      const result = error as { code: number; stdout: string; stderr: string };
      return { code: result.code, stdout: result.stdout, stderr: result.stderr };
    }
  };
  function fill(caseId: string, ...flags: string[]) {
    return cli('fill', '--config', config, '--url', url, '--data', profileData, '--case', caseId, ...flags);
  }
  return { context, page, fill, cli };
}

test('覆盖保护保留零和 false，按原标签页填写并显示无值摘要', async ({ baseURL }, info) => {
  const { context, page, fill } = await attachedProfile(info, baseURL!);
  try {
    await page.getByTestId('employee_code').fill('');
    await page.getByTestId('display_name').fill('手工编辑');
    await page.getByTestId('allowance').fill('0');
    await page.getByTestId('active').setChecked(false);
    await page.evaluate(() => {
      document.documentElement.dataset.fillEvents = '';
      document.querySelector('form')?.addEventListener('input', event => {
        document.documentElement.dataset.fillEvents += `|${(event.target as HTMLElement).dataset.testid}`;
      });
    });
    const result = await fill('PROFILE_002', '--only-empty');
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain('跳过(已有值)');
    await expect(page.getByTestId('employee_code')).toHaveValue('000528');
    await expect(page.getByTestId('display_name')).toHaveValue('手工编辑');
    await expect(page.getByTestId('allowance')).toHaveValue('0');
    await expect(page.getByTestId('active')).not.toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-fill-events', '|employee_code');
    const overlay = page.locator('[data-pageseed-overlay]').getByRole('status');
    await expect(overlay).toContainText('已填 1 项');
    await expect(overlay).not.toContainText('手工编辑');
    expect(await page.getByTestId('employee_code').evaluate(el => el.getAnimations().length)).toBeGreaterThan(0);
    await expect(overlay).toHaveCount(0, { timeout: 5600 });
  } finally {
    await context.close();
  }
});

test('字段白名单、跳过、机器输出、页面告警和原生 confirm 可核对', async ({ baseURL }, info) => {
  const { context, page, fill, cli } = await attachedProfile(info, baseURL!);
  try {
    await page.getByTestId('display_name').fill('保留姓名');
    await page.evaluate(() => {
      const input = document.querySelector('[data-testid="employee_code"]');
      input?.addEventListener('input', () => {
        document.documentElement.dataset.confirmChoice = String(confirm('Confirm change in demo?'));
        const alert = document.querySelector<HTMLElement>('form [role="alert"]')!;
        alert.textContent = '请检查档案资料';
        alert.hidden = false;
      }, { once: true });
    });
    const conflict = await fill('PROFILE_002', '--only', 'employee_code', '--skip', 'display_name', '--json');
    expect(conflict.code).toBe(1);
    expect(JSON.parse(conflict.stdout).runs[0].error).toContain('只能选一个');
    expect((await fill('PROFILE_002', '--only', 'display_typo')).stderr).toContain('没有主表字段');
    const first = await fill('PROFILE_002', '--only', 'employee_code', '--set', 'employee_code=009911', '--no-highlight', '--json');
    expect(first.code, first.stderr).toBe(0);
    const report = JSON.parse(first.stdout).runs[0];
    expect(report.status).toBe('filled');
    expect(report.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ step: 'page.dialog', detail: { type: 'confirm', message: 'Confirm change in demo?', response: 'dismissed' } }),
      expect.objectContaining({ step: '页面告警', detail: '请检查档案资料' }),
    ]));
    await expect(page.getByTestId('employee_code')).toHaveValue('009911');
    await expect(page.getByTestId('display_name')).toHaveValue('保留姓名');
    await expect(page.locator('html')).toHaveAttribute('data-confirm-choice', 'false');
    await expect(page.locator('[data-pageseed-overlay]')).toHaveCount(0);
    const state = info.outputPath('output/.last-run.json');
    expect((await stat(state)).mode & 0o777).toBe(0o600);
    expect(await readFile(state, 'utf8')).not.toContain('009911');
    const last = await cli('last', '--case', 'PROFILE_001', '--only-empty', '--dry-run', '--json');
    expect(last.code, last.stderr).toBe(0);
    expect(JSON.parse(last.stdout).runs[0]).toMatchObject({ requestedCase: 'PROFILE_001', status: 'planned' });
    const second = await fill('PROFILE_002', '--skip', 'employee_code,display_name', '--no-highlight');
    expect(second.code, second.stderr).toBe(0);
    await expect(page.getByTestId('employee_code')).toHaveValue('009911');
    await expect(page.getByTestId('display_name')).toHaveValue('保留姓名');
    await page.goto(page.url() + '?other-form=true');
    const different = await cli('last', '--case', 'PROFILE_002');
    expect(different.code).toBe(1);
    expect(different.stderr).toContain('未找到匹配');
    await expect(page.getByTestId('employee_code')).toHaveValue('000000');
  } finally {
    await context.close();
  }
});

test('附着失败列出已验证、出错和待填字段，给出截图和可用的局部续填参数', async ({ baseURL }, info) => {
  const { context, page, fill } = await attachedProfile(info, baseURL!);
  try {
    await page.evaluate(() => {
      document.querySelector('[data-testid="display_name"]')?.addEventListener('input', () => {
        document.querySelector<HTMLInputElement>('[data-testid="start_date"]')!.readOnly = true;
      }, { once: true });
    });
    const failed = await fill('PROFILE_001');
    expect(failed.code, failed.stderr).toBe(1);
    expect(failed.stdout).toMatch(/pageseed fill .*--only start_date,allowance,active,note/);
    expect(failed.stdout).toMatch(/open output\/runs\/.+\/failure\.png/);
    const journal = /运行记录 (.+run\.json)/.exec(failed.stdout)?.[1];
    expect(journal).toBeTruthy();
    const record = JSON.parse(await readFile(info.outputPath(journal!), 'utf8'));
    expect(record.steps).toEqual(expect.arrayContaining([expect.objectContaining({
      step: 'fill.recovery', detail: expect.objectContaining({
        completed: ['employee_code', 'display_name'],
        failed: { field: 'start_date', stage: 'started' },
        remaining: ['allowance', 'active', 'note'],
      }),
    })]));
    await page.getByTestId('start_date').evaluate((input: HTMLInputElement) => { input.readOnly = false; });
    await page.getByTestId('display_name').fill('继续手填部分');
    const retried = await fill('PROFILE_001', '--only', 'start_date,allowance,active,note');
    expect(retried.code, retried.stderr).toBe(0);
    await expect(page.getByTestId('display_name')).toHaveValue('继续手填部分');
    await expect(page.getByTestId('allowance')).toHaveValue('0');
    await expect(page.getByTestId('active')).not.toBeChecked();
  } finally {
    await context.close();
  }
});
