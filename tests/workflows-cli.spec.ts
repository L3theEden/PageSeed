import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const command = promisify(execFile);

test('CLI 跨模块造数复用实际服务端 ID，批量按顺序单独入账', async ({ request, baseURL }, info) => {
  const config = info.outputPath('settings.json');
  await writeFile(config, JSON.stringify({ demo: { local: { baseUrl: baseURL, timeZone: 'Asia/Shanghai' } } }));
  const cli = (...params: string[]) => command(process.execPath, ['src/cli.ts', ...params], { timeout: 16_000 });
  const seeded = await cli('seed', '--system', 'demo', '--scenario', 'profile-delivery', '--config', config);
  const readIds = (value: string) => [...value.matchAll(/已读回创建记录 ([\w-]+)/g)].map(match => match[1]!);
  const [profileId, deliveryId] = readIds(seeded.stdout);
  expect(profileId).toMatch(/^P-\d+$/);
  expect(deliveryId).toMatch(/^D-\d+$/);
  const delivery = await request.get(`/api/deliveries/${deliveryId}`);
  expect(delivery.ok()).toBe(true);
  expect(await delivery.json()).toMatchObject({ profile_id: profileId, status: 'SCHEDULED' });

  const batch = await cli('seed', '--system', 'demo', '--module', 'order', '--all', '--config', config);
  const businessIds = readIds(batch.stdout);
  expect(businessIds).toHaveLength(2);
  expect(new Set(businessIds).size).toBe(2);
  const journals = [...batch.stdout.matchAll(/运行记录 (\S+run\.json)/g)].map(match => match[1]!);
  expect(journals).toHaveLength(2);
  const records = await Promise.all(journals.map(async file => JSON.parse(await readFile(file, 'utf8'))));
  expect(records.map(record => record.data.caseId)).toEqual(['ORDER_001', 'ORDER_002']);
  expect(records.map(record => record.outcome.businessId)).toEqual(businessIds);
  const diff = records[0].steps.find((step: { step: string }) => step.step === 'page.comparison').detail;
  expect(diff).toEqual(expect.arrayContaining([
    expect.objectContaining({ lineNo: 1, field: 'sku', action: '填写', after: '000125' }),
    expect.objectContaining({ lineNo: 3, field: 'quantity', action: '填写', after: 2 }),
  ]));

  const inspected = await cli('inspect', records[0].runId);
  expect(JSON.parse(inspected.stdout)).toMatchObject({ requestedCase: 'ORDER_001', outcome: { businessId: businessIds[0] } });
  await info.attach('cli-results', { contentType: 'application/json', body: JSON.stringify({ profileId, deliveryId, businessIds, journals }) });
});
