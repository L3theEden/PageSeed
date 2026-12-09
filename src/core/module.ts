import type { Page } from '@playwright/test';
import type { WorkbookCase, WorkbookSchema } from './workbook.ts';

export interface Environment {
  baseUrl: string;
  timeZone: string;
  storageState?: string;
  manualLogin: boolean;
}

export type Progress = (step: string, detail?: unknown) => void;

export type SeedOutcome =
  | { status: 'created'; businessId: string; evidence: unknown }
  | { status: 'rejected'; reason: string }
  | { status: 'unknown'; reason: string; lookup: string };

export interface PageModule {
  schema: WorkbookSchema;
  autoSaveNotice: string;
  open(page: Page, environment: Environment): Promise<void>;
  fill(page: Page, data: WorkbookCase, progress: Progress): Promise<void>;
  seed?(page: Page, data: WorkbookCase, progress: Progress): Promise<SeedOutcome>;
}
