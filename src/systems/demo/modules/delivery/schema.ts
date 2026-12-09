import type { WorkbookSchema } from '../../../../core/workbook.ts';

export const deliverySchema = {
  moduleId: 'delivery',
  version: 1,
  fields: {
    profile_id: { kind: 'text', label: '档案编号', requiredForSeed: true },
    country: { kind: 'enum', label: '国家', requiredForSeed: true, options: [
      { code: 'US', label: '美国', aliases: ['美国'] }, { code: 'CA', label: '加拿大', aliases: ['加拿大'] },
    ] },
    city: { kind: 'enum', label: '城市', requiredForSeed: true, options: [
      { code: 'NYC', label: '纽约', aliases: ['纽约'] }, { code: 'SEA', label: '西雅图', aliases: ['西雅图'] },
      { code: 'TOR', label: '多伦多', aliases: ['多伦多'] }, { code: 'VAN', label: '温哥华', aliases: ['温哥华'] },
    ] },
    scheduled_at: { kind: 'instant', label: '预约时间', requiredForSeed: true },
    instructions: { kind: 'text', label: '配送说明' },
  },
} as const satisfies WorkbookSchema;

export const deliveryCities: ReadonlyMap<string, readonly string[]> = new Map([
  ['US', ['NYC', 'SEA']],
  ['CA', ['TOR', 'VAN']],
]);
