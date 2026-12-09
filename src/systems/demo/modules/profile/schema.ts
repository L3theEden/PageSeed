import type { WorkbookSchema } from '../../../../core/workbook.ts';

export const profileSchema = {
  moduleId: 'profile',
  version: 1,
  fields: {
    employee_code: { kind: 'text', label: '员工编号', requiredForSeed: true },
    display_name: { kind: 'text', label: '姓名', requiredForSeed: true },
    start_date: { kind: 'date', label: '入职日期', requiredForSeed: true },
    allowance: { kind: 'number', label: '津贴', requiredForSeed: true },
    active: { kind: 'boolean', label: '有效', requiredForSeed: true, clearable: false },
    note: { kind: 'text', label: '备注' },
  },
} as const satisfies WorkbookSchema;
