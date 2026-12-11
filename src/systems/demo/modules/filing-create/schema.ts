import type { WorkbookSchema } from '../../../../core/workbook.ts';

export const filingCreateSchema = {
  moduleId: 'filing-create', version: 1,
  fields: {
    title: { kind: 'text', label: '申报标题', requiredForSeed: true },
    category: { kind: 'enum', label: '申报分类', requiredForSeed: true, options: [
      { code: 'GENERAL', label: '常规', aliases: ['常规'] }, { code: 'SPECIAL', label: '专项', aliases: ['专项'] },
    ] },
    correlation_ref: { kind: 'text', label: '关联号', description: '人工草稿可填写。造数提交前自动分配本次唯一关联号。' },
  },
} as const satisfies WorkbookSchema;
