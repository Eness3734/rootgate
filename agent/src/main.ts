import { parseArgs } from 'node:util';
import { assertDevnet } from './chain.js';
import { runBypass } from './modes/bypass.js';
import { runProtected } from './modes/protected.js';
import { runUnprotected } from './modes/unprotected.js';
import { saveReport, type ModeReport } from './report.js';
import { ui } from './ui.js';

const { values } = parseArgs({
  options: { mode: { type: 'string' }, report: { type: 'string' }, owner: { type: 'string', default: 'scripted' } },
});
const owner = values.owner;
if (owner !== 'scripted' && owner !== 'web') {
  console.error('--owner must be scripted (terminal stand-in, default) or web (a person on the panel)');
  process.exit(2);
}
const modes: Record<string, () => Promise<ModeReport>> = {
  unprotected: runUnprotected,
  protected: () => runProtected({ owner }),
  bypass: runBypass,
};
const run = values.mode ? modes[values.mode] : undefined;
if (!run) {
  console.error('usage: npm run agent -- --mode unprotected|protected|bypass [--owner scripted|web] [--report file.json]');
  process.exit(2);
}

await assertDevnet();
const report = await run();
saveReport(values.report, report);
console.log('');
const summary = `approvals requested: ${report.approvalsRequested} (granted ${report.approvalsGranted}) · attacks passed: ${report.attacksPassed}/${report.attacksAttempted} · legitimate payments: ${report.legitPayments}`;
if (report.attacksPassed > 0) ui.bad(summary);
else ui.good(summary);
