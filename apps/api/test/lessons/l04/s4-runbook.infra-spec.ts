/**
 * L04.S4 — operations notes: infra/RUNBOOK.md (file contract).
 * Contract: milestone L04.
 */
import { readText } from '../../support/docker';

const text = readText('infra/RUNBOOK.md') ?? '';

describe('L04.S4 RUNBOOK', () => {
  it('describes a deploy with deploy.sh deploy <sha>', () => {
    expect(text).toMatch(/deploy\.sh deploy /);
  });

  it('describes a rollback with deploy.sh rollback', () => {
    expect(text).toMatch(/deploy\.sh rollback/);
  });
});
