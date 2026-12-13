import type { AttachOptions } from './attach.ts';
import type { FillSelection } from './fill-selection.ts';
import type { Environment, PageModule } from './module.ts';
import { createRedactor, portableText, redactionMemory } from './redact.ts';
import { assertAllowedOrigin } from './route.ts';
import { newRunId, run } from './run.ts';
import type { RunOptions, RunReport, RunResult } from './run.ts';
import { ScenarioSessionPool } from './session-lifecycle.ts';

export interface ScenarioStepOptions {
  module: string;
  caseId: string;
  mode?: 'fill' | 'seed';
  env?: string;
  dataFile?: string;
  overrides?: readonly string[];
  params?: Readonly<Record<string, string>>;
  selection?: FillSelection;
}

export interface ScenarioContext {
  readonly mode: 'fill' | 'seed';
  readonly system: string;
  readonly defaultEnv: string;
  readonly caseId?: string;
  readonly params: Readonly<Record<string, string>>;
  readonly overrides: readonly string[];
  readonly dryRun: boolean;
  seed(step: Omit<ScenarioStepOptions, 'mode'>): Promise<RunResult>;
  fill(step: Omit<ScenarioStepOptions, 'mode'>): Promise<RunResult>;
  step(step: ScenarioStepOptions): Promise<RunResult>;
}

export type Scenario = (context: ScenarioContext) => Promise<number>;

interface ScenarioOptions extends Pick<RunOptions, 'system' | 'environment' | 'attach' | 'trace' | 'record' |
  'json' | 'selection' | 'noHighlight' | 'configFile' | 'onPrepared'> {
  name: string;
  scenario: Scenario;
  mode: ScenarioContext['mode'];
  defaultEnv: string;
  caseId?: string;
  params?: ScenarioContext['params'];
  overrides?: ScenarioContext['overrides'];
  dryRun?: boolean;
  resolveEnvironment(env: string): Environment;
  getModule(id: string): PageModule | undefined;
}

export interface ScenarioReport {
  scenario: string;
  scenarioRunId: string;
  steps: RunReport[];
  exitCode: number;
  error?: string;
}

function assertAttachedEnvironment(attach: AttachOptions, primary: Environment, step: Environment) {
  if (step.storageState !== primary.storageState || step.role !== primary.role || step.manualLogin !== primary.manualLogin) {
    throw new Error('附着场景无法切换登录角色或会话，请改用托管场景。');
  }
  assertAllowedOrigin(attach.url, primary);
  if (step !== primary) {
    assertAllowedOrigin(step.baseUrl, primary);
    assertAllowedOrigin(attach.url, step);
  }
}

export async function runScenario(options: ScenarioOptions): Promise<ScenarioReport> {
  const { name, scenario, mode, system, defaultEnv, environment, attach, dryRun = false } = options;
  const pool = new ScenarioSessionPool(environment, attach, options.json ? console.error : console.log);
  const report: ScenarioReport = { scenario: name, scenarioRunId: newRunId(), steps: [], exitCode: 0 };
  const memory = redactionMemory();
  const redact = createRedactor({ moduleId: '', version: 0, fields: {} }, memory).redact;
  let active: Promise<RunResult> | undefined;
  let handoff: string | undefined;
  let haltedByUnknown = false;
  let failedVerification = false;
  let policyError: Error | undefined;
  let stepCode = 0;

  function rejectPolicy(message: string): never {
    const error = new Error(message);
    policyError ??= error;
    throw error;
  }

  async function execute(step: ScenarioStepOptions, stepMode: ScenarioContext['mode']) {
    const envName = step.env ?? defaultEnv;
    const target = envName === defaultEnv ? environment : options.resolveEnvironment(envName);
    if (attach) assertAttachedEnvironment(attach, environment, target);
    const module = options.getModule(step.module);
    if (!module) throw new Error(`未注册场景模块 ${step.module}`);
    const dataFile = step.dataFile ?? module.dataFile;
    if (!dataFile) throw new Error(`场景模块 ${step.module} 缺少默认工作簿`);
    const onlyEmpty = options.selection?.onlyEmpty || step.selection?.onlyEmpty;
    const selection = stepMode === 'fill' && (options.selection || step.selection)
      ? { ...options.selection, ...step.selection, onlyEmpty }
      : undefined;
    const result = await run({
      mode: stepMode, system, environmentName: envName, environment: target, module, dataFile, caseId: step.caseId,
      overrides: step.overrides, params: step.params, attach, dryRun, selection,
      trace: options.trace, record: options.record, json: options.json, configFile: options.configFile,
      noHighlight: options.noHighlight, onPrepared: options.onPrepared,
      onReport: entry => { report.steps.push(entry); },
      sharedSession: pool.step(envName, target, createRedactor(module.schema, undefined, module).sensitive),
      scenario: { name, runId: report.scenarioRunId, stepIndex: report.steps.length + 1 },
      redactionMemory: memory,
    });
    haltedByUnknown ||= result.outcome?.status === 'unknown';
    failedVerification ||= result.outcome?.status === 'created' && result.outcome.verified === false;
    stepCode = Math.max(stepCode, result.exitCode);
    handoff = stepMode === 'fill' && result.exitCode === 0 ? envName : undefined;
    return result;
  }

  async function step(input: ScenarioStepOptions) {
    const stepMode = input.mode ?? mode;
    if (pool.interrupted) throw new Error('已中断');
    if (stepMode === 'seed' && mode === 'fill') rejectPolicy('fill --scenario 属于只填不提交模式，禁止执行 seed 步骤');
    if (haltedByUnknown) rejectPolicy('前一步提交结果待确认，请先查询，场景已阻止后续步骤');
    if (failedVerification) rejectPolicy('前一步已创建但独立验收未通过，已阻止全部后续步骤');
    if (policyError) throw policyError;
    if (active) rejectPolicy('场景步骤必须按顺序等待完成');
    active = execute(input, stepMode);
    try {
      return await active;
    } catch (error) {
      stepCode = Math.max(stepCode, 1);
      throw error;
    } finally {
      active = undefined;
    }
  }

  try {
    if (attach) {
      if (mode !== 'fill') rejectPolicy('附着场景仅支持 fill');
      assertAllowedOrigin(attach.url, environment);
    }
    report.exitCode = await scenario({
      mode, system, defaultEnv, dryRun, caseId: options.caseId,
      params: options.params ?? {}, overrides: options.overrides ?? [], step,
      seed: input => step({ ...input, mode: 'seed' }),
      fill: input => step({ ...input, mode: 'fill' }),
    });
    if (active) rejectPolicy('场景退出前必须等待所有步骤完成');
    if (policyError) throw policyError;
    if (!dryRun && !attach && !report.exitCode && !stepCode && handoff && !pool.interrupted) await pool.handoff(handoff);
  } catch (error) {
    report.exitCode = 1;
    report.error = portableText(redact(error instanceof Error ? error.message : String(error)));
    console.error(report.error);
  } finally {
    if (active) await active.catch(() => undefined);
    await pool.stop();
  }
  report.exitCode = pool.interrupted ? 130 : haltedByUnknown ? 2 : failedVerification ? 1 : Math.max(report.exitCode, stepCode);
  return report;
}
