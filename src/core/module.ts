import type { Locator, Page } from '@playwright/test';
import type { TypedWorkbookCase, WorkbookCase, WorkbookSchema } from './workbook.ts';

export interface Environment {
  baseUrl: string;
  timeZone: string;
  storageState?: string;
  manualLogin: boolean;
  timeoutMs?: number;
  navigationTimeoutMs?: number;
  channel?: 'chrome' | 'msedge';
  cdpUrl?: string;
  proxy?: { server: string; bypass?: string; username?: string; password?: string };
  ignoreHTTPSErrors?: boolean;
  slowMo?: number;
  role?: string;
  loginUrl?: string;
  loginCheckUrl?: string;
  loginDetection?: { urlPrefix?: string; selector?: string };
  allowedOrigins?: readonly string[];
  blockedOrigins?: readonly string[];
}

export type FieldProgress = { field: string; stage: 'started' | 'verified'; lineNo?: number; detail?: string };
export type Progress = (step: string, detail?: unknown, field?: FieldProgress) => void;
export type PageDetailRow = Record<string, unknown> & { line_no: number };
export type PageValues = Record<string, unknown> & {
  items?: readonly PageDetailRow[];
  details?: Readonly<Record<string, readonly PageDetailRow[]>>;
};

export function pageDetailRows(values: PageValues, detail: { key: string; isLegacyItems: boolean }): readonly PageDetailRow[] | undefined {
  if (detail.isLegacyItems) return values.items;
  if (values.details && Object.hasOwn(values.details, detail.key)) return values.details[detail.key];
}

export type SeedOutcome =
  | { status: 'created'; businessId: string; evidence: unknown; verified?: boolean }
  | { status: 'rejected'; reason: string }
  | { status: 'unknown'; reason: string; lookup: string };

export interface SeedBasis {
  runId: string;
  now: string;
  timeZone: string;
}

export interface SeedContext {
  runId: string;
  system: string;
  environmentName: string;
  environment: Environment;
  params: Readonly<Record<string, string>>;
  dryRun: boolean;
  now: Date;
  /** Reparse the same case and overrides under the original local checkpoint basis. */
  restoreInput(basis: SeedBasis): Promise<WorkbookCase>;
}

export interface SeedPreparation {
  /** Require a private managed context with Service Workers blocked. */
  isolated?: boolean;
  beforeOpen(page: Page): Promise<SeedOutcome | undefined>;
  beforeSubmit?(page: Page): Promise<void>;
  dispose?(): Promise<void>;
}

export type PrepareSeed<S extends WorkbookSchema = WorkbookSchema> = (
  data: TypedWorkbookCase<S>, context: SeedContext, progress: Progress,
) => Promise<SeedPreparation | void>;

export type UrlQuery = Readonly<Record<string, string | { startsWith: string; except?: readonly string[] }>>;

export interface PageModule<S extends WorkbookSchema = WorkbookSchema> {
  schema: S;
  dataFile?: string;
  urlPatterns?: readonly string[];
  urlQuery?: UrlQuery;
  /** Read-only identity inputs, never write these as fields. */
  contextFields?: readonly string[];
  detailContextFields?: Readonly<Record<string, readonly string[]>>;
  fillEffects?: Readonly<Record<string, readonly string[]>>;
  autoSaveNotice: string;
  open(page: Page, environment: Environment, params?: Readonly<Record<string, string>>): Promise<void>;
  /** Opaque record, role and session identity. Never persisted. */
  readIdentity?(page: Page): Promise<string>;
  assertReady(page: Page, intent?: 'fill' | 'capture'): Promise<void>;
  fill(page: Page, data: TypedWorkbookCase<S>, progress: Progress): Promise<void>;
  readValues?(page: Page): Promise<PageValues>;
  fieldLocator?(page: Page, field: string, lineNo?: number, detail?: string): Locator | undefined;
  readValidationErrors?(page: Page): Promise<string[]>;
  prepareSeed?: PrepareSeed<S>;
  seed?(page: Page, data: TypedWorkbookCase<S>, progress: Progress): Promise<SeedOutcome>;
}
