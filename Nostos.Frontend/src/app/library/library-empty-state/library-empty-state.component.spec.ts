import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { LibraryEmptyState } from './library-empty-state.component';

describe('LibraryEmptyState', () => {
  let fixture: ComponentFixture<LibraryEmptyState>;
  const el = () => fixture.nativeElement as HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [LibraryEmptyState], providers: [provideRouter([])] }).compileComponents();
    fixture = TestBed.createComponent(LibraryEmptyState);
    fixture.detectChanges();
  });

  it('offers Add your first book when the library itself is empty', () => {
    const button = el().querySelector('button') as HTMLButtonElement;
    expect(el().textContent).toContain('Your library is empty');
    expect(button.textContent?.trim()).toBe('Add your first book');
  });

  it('shows the first-quote guide with its three steps when the library is empty', () => {
    const guide = el().querySelector('[data-testid="first-quote-guide"]') as HTMLElement;
    expect(guide).not.toBeNull();
    expect(guide.getAttribute('aria-labelledby')).toBe('first-quote-title');
    expect(guide.querySelector('h2')?.textContent?.trim()).toBe('Start your first quote');

    const steps = Array.from(guide.querySelectorAll('ol > li')).map((li) => li.textContent?.trim());
    expect(steps).toEqual([
      'Add a book, or bring in highlights you already have from Kindle, Readwise, Kobo or Apple Books.',
      'Keep a line you want to remember.',
      'Open Studio, type @, and pick the line. It arrives with its source attached.',
    ]);
  });

  it('links Import highlights to the Import section of Settings', () => {
    const link = el().querySelector('[data-testid="first-quote-import"]') as HTMLAnchorElement;
    expect(link.tagName).toBe('A');
    expect(link.textContent?.trim()).toBe('Import highlights');
    expect(link.getAttribute('href')).toBe('/settings?section=import');
  });

  it('reports Add your first book', () => {
    const added: boolean[] = [];
    fixture.componentInstance.addBook.subscribe(() => added.push(true));

    (el().querySelector('button') as HTMLButtonElement).click();

    expect(added).toEqual([true]);
  });

  it('names the search that found nothing and offers to clear just it', () => {
    fixture.componentRef.setInput('search', '  zzz  ');
    fixture.detectChanges();

    expect(el().textContent).toContain('No books match "zzz"');
    expect(el().querySelector('button')?.textContent?.trim()).toBe('Clear search');
    expect(el().querySelector('[data-testid="first-quote-guide"]')).toBeNull();
    expect(el().querySelector('a')).toBeNull();
  });

  it('offers to clear the filters when those emptied the shelf', () => {
    fixture.componentRef.setInput('hasFilters', true);
    fixture.detectChanges();

    expect(el().textContent).toContain('Nothing matches these filters');
    expect(el().querySelector('button')?.textContent?.trim()).toBe('Clear filters');
    expect(el().querySelector('[data-testid="first-quote-guide"]')).toBeNull();
    expect(el().querySelector('a')).toBeNull();
  });

  it('reports the action that was pressed', () => {
    const cleared: boolean[] = [];
    fixture.componentInstance.clearFilters.subscribe(() => cleared.push(true));
    fixture.componentRef.setInput('hasFilters', true);
    fixture.detectChanges();

    (el().querySelector('button') as HTMLButtonElement).click();

    expect(cleared).toEqual([true]);
  });

  it('keeps the shelf class the layout and e2e hooks expect', () => {
    expect(el().classList.contains('books-empty-state')).toBe(true);
  });
});
