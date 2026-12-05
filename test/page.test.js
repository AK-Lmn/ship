import { describe, expect, test } from 'bun:test';
import { PAGE } from '../src/page.js';

// The browser behaviour is checked with a real browser run (see the PR). These guard the parts that must not regress.
describe('the page', () => {
  test('the form recovers when Ship cannot be reached, and says so', () => {
    expect(PAGE).toContain('Could not reach Ship. Check your connection and try again.');
    expect(PAGE).toContain('status: 0');
  });
  test('a session that ended offers sign-in instead of a bare error', () => {
    expect(PAGE).toContain('if (created.status === 401) return askSignIn();');
  });
});
