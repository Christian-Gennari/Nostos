import { readFileSync } from 'node:fs';
import { passageBodyHtml, passageSourceParams, pdfSelectionText } from './passage-viewer.helpers';

describe('passage viewer helpers (issue #1014)', () => {
  it('uses the saved markup, with the reader note opening the first page', () => {
    expect(passageBodyHtml({ html: '<p>Imagine, <em>then</em></p>', text: 'Imagine, then', content: '' })).toBe(
      '<p>Imagine, <em>then</em></p>',
    );
    expect(passageBodyHtml({ html: '<p>x</p>', text: 'x', content: 'Why <this>?' })).toBe(
      '<aside class="pv-note">Why &lt;this&gt;?</aside><p>x</p>',
    );
  });

  it('shows a topic link in the note as its words, not its markup', () => {
    expect(passageBodyHtml({ html: '<p>x</p>', text: 'x', content: 'About [[Freedom]] and [[Grace]].' })).toBe(
      '<aside class="pv-note">About Freedom and Grace.</aside><p>x</p>',
    );
  });

  it('sets plain text as escaped paragraphs when there is no markup', () => {
    expect(passageBodyHtml({ html: null, text: 'One  line\nwraps.\n\nTwo & <b>', content: '' })).toBe(
      '<p>One line wraps.</p><p>Two &amp; &lt;b&gt;</p>',
    );
  });

  it('has nothing to show for a passage without text, note or not', () => {
    expect(passageBodyHtml({ html: null, text: null, content: 'A note' })).toBe('');
  });

  it('opens the book at the start of the passage, in its own terms', () => {
    expect(passageSourceParams({ anchorKind: 'epub_cfi', start: 'epubcfi(/6/4!/4/2/1:0)' })).toEqual({
      sourceCfi: 'epubcfi(/6/4!/4/2/1:0)',
      intent: 'lookup',
    });
    expect(passageSourceParams({ anchorKind: 'pdf_page', start: '241' })).toEqual({
      sourcePage: 241,
      intent: 'lookup',
    });
    expect(passageSourceParams({ anchorKind: 'audio_timestamp', start: '3600.5' })).toEqual({
      sourceTime: 3600.5,
      intent: 'lookup',
    });
    expect(passageSourceParams({ anchorKind: 'pdf_page', start: '0' })).toBeNull();
    expect(passageSourceParams({ anchorKind: 'unknown', start: 'x' })).toBeNull();
  });

  it('turns text selected on a PDF page into a clean quote', () => {
    expect(pdfSelectionText('o\uFB00 the \uFB01rst \uFB02oor, e\uFB03cient\nand  \uFB02uent')).toBe(
      'off the first floor, efficient and fluent',
    );
    expect(pdfSelectionText('a hyphen-\nated word and a well-\nKnown one')).toBe('a hyphenated word and a well- Known one');
    expect(pdfSelectionText('  \n ')).toBe('');
  });

  it('matches the PDF reader dark page filter without colour fringes', () => {
    const css = readFileSync('src/app/ui/passage-viewer/passage-viewer.component.css', 'utf-8');
    expect(css).toContain('filter: grayscale(1) invert(0.93)');
    expect(css).not.toContain('invert(1) hue-rotate(180deg)');
  });
});
