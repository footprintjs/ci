import { flowChart, decide } from 'footprintjs';
import { QUIET_LOGGER } from '../release-route/chart/stage.mjs';

const routes = [
  ['failed', 'failures', 'Fix the recorded failure before trying again'],
  ['hold', 'issues', 'Resolve the package or dependency conflict'],
  ['verify', 'missing', 'Collect the missing test evidence'],
  ['candidate', 'prereleases', 'Test the final bytes separately'],
  ['unchanged', 'unchanged', 'Keep the accepted combination'],
  ['rollback', 'rollback', 'Review restoration of the earlier combination'],
];

const decision = scope => decide(scope,
  routes.map(([then, key, label]) => ({ when: { [key]: { gt: 0 } }, then, label })),
  { branch: 'propose', label: 'Review the new combination' });

export function versionChart({ select, verify }) {
  const choice = flowChart('Select exact package versions and affected consumers', select, 'select-set')
    .setLogger(QUIET_LOGGER)
    .addFunction('Check the locks and consumer reports', verify, 'check-receipts')
    .addDeciderFunction('Which action does the evidence support?', decision, 'select-next');
  for (const [next, , label] of routes) choice.addFunctionBranch(next, label, s => { s.next = next; });
  return choice.addFunctionBranch('propose', 'Propose a reviewed set update', s => { s.next = 'propose'; })
    .setDefault('propose').end().build();
}
