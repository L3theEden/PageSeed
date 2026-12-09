import type { Page } from '@playwright/test';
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
}

export type Progress = (step: string, detail?: unknown) => void;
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
  autoSaveNotice: string;
  open(page: Page, environment: Environment, params?: Readonly<Record<string, string>>): Promise<void>;
  assertReady(page: Page): Promise<void>;
  fill(page: Page, data: TypedWorkbookCase<S>, progress: Progress): Promise<void>;
  readValues?(page: Page): Promise<PageValues>;
  seed?(page: Page, data: TypedWorkbookCase<S>, progress: Progress): Promise<SeedOutcome>;
}
