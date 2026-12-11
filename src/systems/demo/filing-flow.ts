import type { Scenario, ScenarioContext, ScenarioStepOptions } from '../../core/scenario.ts';
import type { SeedOutcome } from '../../core/module.ts';

type Section = 'a' | 'b';

const adminCases = new Map([
  ['', 'FILING_ADMIN_NONE'], ['a', 'FILING_ADMIN_A'], ['b', 'FILING_ADMIN_B'], ['a,b', 'FILING_ADMIN_BOTH'],
]);
const chapters = {
  a: { module: 'filing-section-a', caseId: 'FILING_SECTION_A_001', envParam: 'section-a-env' },
  b: { module: 'filing-section-b', caseId: 'FILING_SECTION_B_001', envParam: 'section-b-env' },
} as const;

function requestedSections(value: string | undefined): Section[] {
  if (value === 'none') return [];
  const sections = (value ?? 'a,b').split(',').map(section => section.trim()).sort();
  if (!adminCases.has(sections.join(',')) || sections.includes('')) {
    throw new Error('sections 应为 a、b、a,b 或 none。');
  }
  return sections as Section[];
}

function enabledSections(outcome: Extract<SeedOutcome, { status: 'created' }>): Section[] {
  const sections = (outcome.evidence as { record?: { enabledSections?: unknown } } | undefined)?.record?.enabledSections;
  if (!Array.isArray(sections) || sections.some(section => section !== 'a' && section !== 'b') ||
      sections.length !== new Set(sections).size) {
    throw new Error('章节设置已保存，但读回的启用章节无效。请核对记录后再继续。');
  }
  return [...sections].sort() as Section[];
}

async function runChapters(ctx: ScenarioContext, sections: Section[], filingId: string, fillLast: boolean) {
  for (const [index, section] of sections.entries()) {
    const chapter = chapters[section];
    const result = await ctx.step({
      module: chapter.module, caseId: chapter.caseId, env: ctx.params[chapter.envParam],
      params: { filing_id: filingId }, mode: fillLast && index === sections.length - 1 ? 'fill' : undefined,
    });
    if (result.exitCode) return result.exitCode;
  }
  return 0;
}

export const filingFlow: Scenario = async ctx => {
  const { sections, mode, filing_id: existingId, 'admin-env': adminEnv } = ctx.params;
  const requested = requestedSections(sections);
  if (mode !== undefined && (mode !== 'fill-last' || ctx.mode !== 'seed')) {
    throw new Error('mode=fill-last 仅用于 seed 场景。');
  }
  if (existingId !== undefined && (ctx.mode !== 'fill' || !/^FLG-\d+$/.test(existingId))) {
    throw new Error('filing_id 仅用于填写已有申报，请提供有效的申报 ID。');
  }
  const admin: Omit<ScenarioStepOptions, 'mode'> = {
    module: 'filing-admin', caseId: adminCases.get(requested.join(','))!, env: adminEnv,
  };
  if (existingId) {
    const result = await ctx.fill({ ...admin, params: { filing_id: existingId }, overrides: ctx.overrides });
    if (result.exitCode) return result.exitCode;
    return runChapters(ctx, requested, existingId, false);
  }

  const created = await ctx.step({ module: 'filing-create', caseId: ctx.caseId ?? 'FILING_CREATE_001', overrides: ctx.overrides });
  if (created.exitCode || ctx.dryRun || ctx.mode === 'fill') return created.exitCode;
  if (created.outcome?.status !== 'created') return 1;
  const filingId = created.outcome.businessId;
  const configured = await ctx.seed({ ...admin, params: { filing_id: filingId } });
  if (configured.exitCode || configured.outcome?.status !== 'created') return configured.exitCode || 1;
  return runChapters(ctx, enabledSections(configured.outcome), filingId, mode === 'fill-last');
};
