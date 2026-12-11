import { describe, expect, test } from 'bun:test';
import { PAGE } from '../src/page.js';

// The browser behaviour is checked with a real browser run (see the PR). These guard the parts that must not regress.
describe('the page', () => {
  test('the form recovers when Ship cannot be reached, and says so', () => {
    expect(PAGE).toContain('Could not reach Ship. Check your connection and try again.');
    expect(PAGE).toContain('status: 0');
  });
  test('project and service cards can be reached and opened from the keyboard', () => {
    expect(PAGE).toContain('tabindex="0" role="button" data-id=');
    expect(PAGE).toContain("e.key === 'Enter' || e.key === ' '");
  });
  test('a session that ended offers sign-in instead of a bare error', () => {
    expect(PAGE).toContain('if (created.status === 401) return askSignIn();');
  });
  test('a deploy still building after a reload keeps updating its card', () => {
    expect(PAGE).toContain("projects.filter((p) => p.deployId && p.status !== 'live' && p.status !== 'failed').forEach(poll);");
  });
  test('a server error on the deploy poll is retried, not reported as a missing deploy', () => {
    expect(PAGE).toContain("if (!res.ok && res.status !== 401 && res.status !== 404) { msg('Ship could not read this deploy. Retrying...'); again(); return; }");
  });
  test('touch targets are at least 40px tall', () => {
    expect(PAGE).toContain('button,.proj,.tab,input{min-height:40px}');
    expect(PAGE).toContain('.dom a{display:inline-block;min-height:40px;line-height:40px}');
  });
  test('button labels reach 4.5:1 (white on #6d5ce8 is 4.83:1; the old accent was 3.33:1)', () => {
    expect(PAGE).toContain('button{background:var(--btn);color:#fff;');
    expect(PAGE).toContain('--btn:#6d5ce8');
  });
  test('the repo field has an accessible name (a placeholder is not a label)', () => {
    expect(PAGE).toMatch(/<input id="repo" aria-label="[^"]+"/);
  });
  test('the side panel width comes from the stylesheet, so the phone rule can take it to full width', () => {
    // An inline width beats the max-width media rule: on a phone the open panel took 380px and squeezed the list to nothing.
    expect(PAGE).not.toMatch(/id="side" style="/);
    expect(PAGE).toContain('@media (max-width:760px){aside{display:none}.side{width:100%}');
    // With the panel open on a phone, the list is hidden so the panel gets the whole width.
    expect(PAGE).toContain('.main:has(.side.open) .canvas{display:none}');
  });
  test('the share tab makes no billing claim the code does not back', () => {
    expect(PAGE).not.toContain('billed to the provider account');
  });
  test('header Ship, Projects, and flisk.si are keyboard-focusable links (#24)', () => {
    expect(PAGE).toContain('<a class="logo" href="/"');
    expect(PAGE).toContain('<a href="#projects"');
    expect(PAGE).toContain('<a class="muted" href="https://flisk.si"');
  });
});
