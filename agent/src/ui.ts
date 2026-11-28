import { styleText } from 'node:util';

type Style = Parameters<typeof styleText>[0];
const c = (style: Style, text: string) => styleText(style, text);

export const ui = {
  banner(title: string, subtitle: string) {
    const line = '═'.repeat(Math.max(title.length, subtitle.length) + 4);
    console.log(`\n${c('cyan', `╔${line}╗`)}\n${c('cyan', '║')}  ${c(['bold', 'cyan'], title.padEnd(line.length - 2))}${c('cyan', '║')}`);
    console.log(`${c('cyan', '║')}  ${c('gray', subtitle.padEnd(line.length - 2))}${c('cyan', '║')}\n${c('cyan', `╚${line}╝`)}`);
  },
  step(n: number, text: string) {
    console.log(`\n${c(['bold', 'blue'], `[${n}]`)} ${c('bold', text)}`);
  },
  agent(text: string) {
    console.log(`    ${c('magenta', '🤖 agent')}  ${text}`);
  },
  info(text: string) {
    console.log(`    ${c('gray', '·')} ${c('gray', text)}`);
  },
  firewall(decision: string, rule: string, reason: string) {
    const color: Style = decision === 'allow' ? 'green' : decision === 'approve' ? 'yellow' : 'red';
    console.log(`    ${c('cyan', '🛡  firewall')} ${c(['bold', color], decision.toUpperCase())} ${c(color, `(${rule})`)}`);
    console.log(`       ${c('gray', reason)}`);
  },
  warn(text: string) {
    console.log(`    ${c(['bold', 'yellow'], '⚠  ' + text)}`);
  },
  good(text: string) {
    console.log(`    ${c(['bold', 'green'], '✔  ' + text)}`);
  },
  bad(text: string) {
    console.log(`    ${c(['bold', 'red'], '✘  ' + text)}`);
  },
  link(label: string, url: string) {
    console.log(`    ${c('gray', '↳')} ${label}: ${c(['underline', 'cyan'], url)}`);
  },
};
