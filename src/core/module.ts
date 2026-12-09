import type { Locator, Page } from '@playwright/test';
import type { TypedWorkbookCase, WorkbookSchema } from './workbook.ts';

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

export type FieldProgress = { field: string; stage: 'started' | 'verified'; lineNo?: number };
export type Progress = (step: string, detail?: unknown, field?: FieldProgress) => void;
export type PageValues = Record<string, unknown> & {
  items?: readonly (Record<string, unknown> & { line_no: number })[];
};

export type SeedOutcome =
  | { status: 'created'; businessId: string; evidence: unknown }
  | { status: 'rejected'; reason: string }
  | { status: 'unknown'; reason: string; lookup: string };

export interface PageModule<S extends WorkbookSchema = WorkbookSchema> {
  schema: S;
  dataFile?: string;
  urlPatterns?: readonly string[];
  fillEffects?: Readonly<Record<string, readonly string[]>>;
  autoSaveNotice: string;
  open(page: Page, environment: Environment, params?: Readonly<Record<string, string>>): Promise<void>;
  assertReady(page: Page): Promise<void>;
  fill(page: Page, data: TypedWorkbookCase<S>, progress: Progress): Promise<void>;
  readValues?(page: Page): Promise<PageValues>;
  fieldLocator?(page: Page, field: string, lineNo?: number): Locator | undefined;
  readValidationErrors?(page: Page): Promise<string[]>;
  seed?(page: Page, data: TypedWorkbookCase<S>, progress: Progress): Promise<SeedOutcome>;
}
