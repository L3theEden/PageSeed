import type { WorkbookSchema } from '../../../../core/workbook.ts';

export const filingAdminSchema = {
  moduleId: 'filing-admin', version: 1,
  fields: {
    section_a: { kind: 'boolean', label: '启用章节 A', clearable: false, requiredForSeed: true },
    section_b: { kind: 'boolean', label: '启用章节 B', clearable: false, requiredForSeed: true },
  },
} as const satisfies WorkbookSchema;
