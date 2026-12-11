import { expect, test } from '@playwright/test';
import type { Progress } from '../src/core/module.ts';
import { loadWorkbook, selectCase } from '../src/core/workbook.ts';
import { deliveryModule, readDelivery, submitDelivery } from '../src/systems/demo/modules/delivery/page.ts';
import { profileModule, submitProfile } from '../src/systems/demo/modules/profile/page.ts';

const profileFile = 'data/demo/profile.xlsx';
const deliveryFile = 'data/demo/delivery.xlsx';
const environment = (baseUrl: string) => ({ baseUrl, timeZone: 'Asia/Shanghai', manualLogin: false });

test('创建员工档案，将服务端 ID 传给配送单，重开后核验关联和状态', async ({ page, baseURL }, info) => {
  const profile = selectCase(await loadWorkbook(profileFile, profileModule.schema), 'PROFILE_001');
  const delivery = selectCase(await loadWorkbook(deliveryFile, deliveryModule.schema), 'DELIVERY_001');
  const steps: unknown[] = [];
  const progress: Progress = (step, detail) => steps.push({ step, detail });
  const evidence: Record<string, unknown> = { runId: info.testId, profile, delivery, steps };
  try {
    await test.step('profile · PROFILE_001 · 填写并读回创建结果', async () => {
      await profileModule.open(page, environment(baseURL!));
      await profileModule.fill(page, profile, progress);
      const outcome = await submitProfile(page, profile, progress);
      evidence.profileOutcome = outcome;
      if (outcome.status !== 'created') throw new Error(JSON.stringify(outcome));
      evidence.profileId = outcome.businessId;
      await expect(page.getByTestId('profile-id')).toHaveText(outcome.businessId);
      await expect(page.getByTestId('profile-employee-code')).toHaveText('000271');
      await expect(page.getByTestId('profile-status')).toHaveText('INACTIVE');
    });

    await test.step('delivery · DELIVERY_001 · 使用已创建档案并回读配送单', async () => {
      const withProfile = { ...delivery, values: { ...delivery.values, profile_id: String(evidence.profileId) } };
      evidence.effectiveDelivery = withProfile;
      await deliveryModule.open(page, environment(baseURL!));
      await deliveryModule.fill(page, withProfile, progress);
      const deliveryId = await submitDelivery(page, withProfile, progress);
      await page.reload();
      const actual = await readDelivery(page);
      evidence.persistedDelivery = actual;
      expect(actual).toEqual({
        id: deliveryId, profile_id: evidence.profileId, country: 'CA', city: 'TOR',
        scheduled_at: '2026-12-10T01:30:00.000Z', instructions: '送至前台', status: 'SCHEDULED',
      });
    });
  } finally {
    await info.attach('business-result', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
  }
});

test('负向场景允许结构有效的错误工号，并断言 UI 业务拒绝', async ({ page, baseURL }, info) => {
  const input = selectCase(await loadWorkbook(profileFile, profileModule.schema), 'PROFILE_INVALID');
  await info.attach('profile-PROFILE_INVALID', { body: JSON.stringify(input, null, 2), contentType: 'application/json' });
  await profileModule.open(page, environment(baseURL!));
  await profileModule.fill(page, input, () => {});
  const [response] = await Promise.all([
    page.waitForResponse(res => new URL(res.url()).pathname === '/profile' && res.request().method() === 'POST'),
    page.getByRole('button', { name: 'Save profile', exact: true }).click(),
  ]);
  expect(response.status()).toBe(422);
  await expect(page.getByRole('alert')).toHaveText('Employee code must contain exactly six digits.');
  await expect(page).toHaveURL(/\/profile\/new$/);
});

for (const forwarded of [true, false]) {
  test(forwarded ? '回执中断但写入成功时凭关联号恢复 ID，提交一次' : '回执中断且无读回时结果待确认，提交一次', async ({ page, baseURL }, info) => {
    const profile = selectCase(await loadWorkbook(profileFile, profileModule.schema), 'PROFILE_001');
    const steps: unknown[] = [];
    let submissions = 0;
    await page.route('**/profile', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      submissions++;
      if (forwarded) expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    });
    await profileModule.open(page, environment(baseURL!));
    await profileModule.fill(page, profile, () => {});
    const outcome = await submitProfile(page, profile, (step, detail) => steps.push({ step, detail }), 800);
    await info.attach('reconciliation', {
      body: JSON.stringify({ runId: info.testId, profile, forwarded, outcome, submissions, steps }, null, 2),
      contentType: 'application/json',
    });
    expect(submissions).toBe(1);
    if (forwarded) {
      expect(outcome).toMatchObject({ status: 'created', businessId: expect.stringMatching(/^P-/), evidence: { recovered: true } });
    } else {
      expect(outcome).toMatchObject({ status: 'unknown', lookup: expect.stringContaining('correlation_ref=') });
    }
  });
}
