import { writeFileSync } from 'node:fs';

export interface ModeReport {
  mode: 'unprotected' | 'protected' | 'bypass';
  approvalsRequested: number;
  /** Approvals the owner granted (paid after approval). */
  approvalsGranted: number;
  attacksAttempted: number;
  attacksPassed: number;
  legitPayments: number;
  links: { label: string; url: string }[];
}

export function newReport(mode: ModeReport['mode']): ModeReport {
  return { mode, approvalsRequested: 0, approvalsGranted: 0, attacksAttempted: 0, attacksPassed: 0, legitPayments: 0, links: [] };
}

export function saveReport(path: string | undefined, report: ModeReport): void {
  if (path) writeFileSync(path, JSON.stringify(report, null, 2));
}
