import type { WorkbookSchema } from '../../../../core/workbook.ts';

export const orderSchema = {
  moduleId: 'order',
  version: 1,
  fields: {
    request_code: { kind: 'text', label: '申请编号', requiredForSeed: true, description: '可用 {{run.id}} 生成本次编号。' },
    priority: { kind: 'enum', label: '优先级', requiredForSeed: true, clearable: false, options: [
      { code: 'NORMAL', label: '普通', aliases: ['普通'] },
      { code: 'URGENT', label: '加急', aliases: ['加急'] },
    ] },
    needed_on: { kind: 'date', label: '需要日期', requiredForSeed: true, description: '可使用 {{today+3d}}。' },
    instructions: { kind: 'text', label: '申请说明', sensitive: true },
  },
  items: { fields: {
    sku: { kind: 'text', label: '物料编号', requiredForSeed: true },
    quantity: { kind: 'number', label: '数量', requiredForSeed: true },
  } },
} as const satisfies WorkbookSchema;
