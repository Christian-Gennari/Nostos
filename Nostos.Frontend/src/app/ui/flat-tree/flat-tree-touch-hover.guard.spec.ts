/// <reference types="node" />
/**
 * The shared flat tree's touch contract (#1511, studio folder phone layout).
 *
 * A touch tap synthesizes a hover before its click, and the browser keeps that
 * hover on the last-tapped element. On a Studio folder row that left two
 * artifacts on a phone: the 44px chevron painted a grey square over the left
 * end of the selected folder pill, and the row kept a hover ground when the
 * folder was only expanded (not selected). Both hover treatments belong to a
 * pointer that can really hover.
 *
 * jsdom applies no media queries, so this cannot be observed on a rendered
 * element in the unit suite; the check is on the stylesheet itself.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { describe, expect, it } from 'vitest';

const FINE_HOVER = /^@media\s*\(\s*hover:\s*hover\s*\)\s*and\s*\(\s*pointer:\s*fine\s*\)\s*$/;

/** Comments are stripped so a rule quoted in prose can never satisfy a check. */
const CSS = readFileSync(
  path.resolve(process.cwd(), 'src/app/ui/flat-tree/flat-tree.component.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '');

/** The body of the block whose opening brace is at `open`. */
function blockAt(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error('unbalanced braces in flat-tree.component.css');
}

/** Splits top-level CSS into fine-hover media bodies and everything else. */
function splitFineHover(source: string): { fine: string; rest: string } {
  let fine = '';
  let rest = '';
  let i = 0;
  while (i < source.length) {
    const media = source.indexOf('@media', i);
    if (media < 0) {
      rest += source.slice(i);
      break;
    }
    const brace = source.indexOf('{', media);
    if (brace < 0) {
      rest += source.slice(i);
      break;
    }
    const prelude = source.slice(media, brace).trim();
    const body = blockAt(source, brace);
    const end = brace + body.length + 1;
    if (FINE_HOVER.test(prelude)) {
      rest += source.slice(i, media);
      fine += body;
    } else {
      rest += source.slice(i, end);
    }
    i = end;
  }
  return { fine, rest };
}

describe('Flat tree touch hover contract', () => {
  const { fine, rest } = splitFineHover(CSS);

  it('keeps row hover grounding on hover-capable fine pointers only', () => {
    expect(rest).not.toMatch(/\.tree-row:hover\s*\{/);
    expect(fine).toMatch(/\.tree-row:hover\s*\{/);
  });

  it('keeps the chevron hover chip on hover-capable fine pointers only', () => {
    expect(rest).not.toMatch(/\.toggle-btn:hover\s*\{/);
    expect(fine).toMatch(/\.toggle-btn:hover\s*\{/);
  });

  it('keeps the 44px touch sizing on coarse pointers, not narrow mouse windows', () => {
    expect(CSS).toMatch(
      /@media\s*\(\s*max-width:\s*768px\s*\)\s*and\s*\(\s*pointer:\s*coarse\s*\)\s*\{/,
    );
    expect(CSS).not.toMatch(/@media\s*\(\s*max-width:\s*768px\s*\)\s*\{/);
  });
});
