import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ReadDialog } from './read-dialog.component';

describe('ReadDialog', () => {
  let fixture: ComponentFixture<ReadDialog>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ReadDialog],
    }).compileComponents();

    fixture = TestBed.createComponent(ReadDialog);
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('bookTitle', 'Dracula');
    fixture.detectChanges();
  });

  it('renders Read the book with Read along with audio and Switch to ebook rows', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('#read-dialog-title')?.textContent?.trim()).toBe('Read the book');
    expect(el.querySelector('.read-dialog-subtitle')?.textContent?.trim()).toBe('Dracula');

    const readAlong = el.querySelector('[data-testid="read-dialog-read-along"]') as HTMLButtonElement;
    expect(readAlong.textContent).toContain('Read along with audio');
    expect(readAlong.textContent).toContain('Open the ebook and keep listening');

    const switchEbook = el.querySelector('[data-testid="read-dialog-switch-ebook"]') as HTMLButtonElement;
    expect(switchEbook.textContent).toContain('Switch to ebook');
    expect(switchEbook.textContent).toContain('Pause audio and read from this spot');
  });

  it('emits readAlong and switchToEbook when rows are clicked', () => {
    const readAlongSpy = vi.fn();
    const switchEbookSpy = vi.fn();
    fixture.componentInstance.readAlong.subscribe(readAlongSpy);
    fixture.componentInstance.switchToEbook.subscribe(switchEbookSpy);

    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('[data-testid="read-dialog-read-along"]') as HTMLButtonElement).click();
    (el.querySelector('[data-testid="read-dialog-switch-ebook"]') as HTMLButtonElement).click();

    expect(readAlongSpy).toHaveBeenCalledTimes(1);
    expect(switchEbookSpy).toHaveBeenCalledTimes(1);
  });
});
