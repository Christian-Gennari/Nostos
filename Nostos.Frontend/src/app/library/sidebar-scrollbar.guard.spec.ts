/// <reference types="node" />
/**
 * The library and Brain sidebars scroll without a visible scrollbar. The rail
 * still has to be a real scroll container, and forced-colors/high-contrast
 * modes must get the native bar back because there it is the scroll cue.
 *
 * jsdom cannot report scrollbar layout, so this checks the shared `.side-nav`
 * recipe in styles.css directly.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { describe, expect, it } from 'vitest';

const CSS = readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8');

/** Comments are stripped so selectors quoted in prose cannot satisfy a check. */
const SOURCE = CSS.replace(/\/\*[\s\S]*?\*\//g, '');

/** The body of the rule whose selector starts with `selector`. */
function ruleBody(selector: string): string {
  const start = SOURCE.indexOf(`${selector} {`);
  expect(start, `missing rule: ${selector}`).toBeGreaterThanOrEqual(0);
  const open = SOURCE.indexOf('{', start);
  const close = SOURCE.indexOf('}', open);
  return SOURCE.slice(open + 1, close);
}

describe('Sidebar scroll area', () => {
  const scrollArea = ruleBody('.side-nav .nav-scroll-area');

  it('keeps scrolling while hiding the scrollbar', () => {
    expect(scrollArea).toMatch(/overflow-y:\s*auto\s*;/);
    expect(scrollArea).toMatch(/scrollbar-width:\s*none\s*;/);
  });

  it('hides the legacy WebKit scrollbar where scrollbar-width is unsupported', () => {
    expect(SOURCE).toMatch(
      /@supports not \(scrollbar-width: none\)\s*\{\s*\.side-nav \.nav-scroll-area::-webkit-scrollbar\s*\{\s*display:\s*none\s*;\s*\}\s*\}/,
    );
  });

  it('does not fade a scrollbar back in on hover or focus', () => {
    expect(SOURCE).not.toMatch(
      /\.side-nav:is\(:hover, :focus-within\) \.nav-scroll-area/,
    );
  });

  it('restores the native scrollbar for forced-colors and high contrast', () => {
    expect(SOURCE).toMatch(
      /@media \(forced-colors: active\), \(prefers-contrast: more\)\s*\{\s*\.side-nav \.nav-scroll-area\s*\{\s*scrollbar-width:\s*auto\s*;\s*scrollbar-color:\s*auto\s*;\s*\}\s*\}/,
    );
  });
});
