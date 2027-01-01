import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';

import { BookDetail } from '../book-detail.component';
import { Book } from '../../core/dtos/book.dtos';
import { Note } from '../../core/dtos/note.dtos';
import { bookNotes, brainReads, notesPage } from '../book-detail.testing';
import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
import { AssistantStatusService } from '../../ui/assistant/assistant-status.service';
import { AssistantVoiceService } from '../../ui/assistant/assistant-voice.service';
import { PageCaptureJob, PageReading } from './page-capture.service';
import { OcrWord, PageOcrService } from './page-ocr';
import { PageCaptureWords, PhotoQuote, PhotoQuoteModal } from './photo-quote-modal.component';

const words: OcrWord[] = 'They waited by the fjord. Nobody came.'.split(' ').map((text, i) => {
  const line = i < 5 ? 0 : 1;
  const left = 0.1 + (i - line * 5) * 0.15;
  const box = { left, top: 0.1 + line * 0.1, right: left + 0.12, bottom: 0.14 + line * 0.1 };
  return { text, confidence: 95, paragraph: line, line, box };
});

class FakeOcr {
  languages: string[] = [];
  read(_photo: Blob, language: string) {
    this.languages.push(language);
    return Promise.resolve(words);
  }
}

const photo = new Blob(['jpeg'], { type: 'image/jpeg' });
URL.createObjectURL ??= () => 'blob:page';
URL.revokeObjectURL ??= () => {};

const voice = {
  status: signal('idle'),
  error: signal(null),
  elapsedSeconds: signal(65),
  isRecording: () => voice.status() === 'recording',
  isTranscribing: () => voice.status() === 'transcribing',
  isBusy: () => voice.status() !== 'idle',
  onTranscript: null as ((text: string) => void) | null,
  start: () => voice.status.set('recording'),
  stop: () => voice.status.set('transcribing'),
  cancel: () => voice.status.set('idle'),
};

describe('PhotoQuoteModal (issue #2085)', () => {
  let fixture: ComponentFixture<PhotoQuoteModal>;
  let said: PageCaptureWords[];
  let saved: PhotoQuote[];
  let checked: string[];

  const el = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
    fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as T | null;
  const title = () => fixture.nativeElement.querySelector('.capture-panel h3').textContent.trim();
  const reading = (read = words): PageReading => ({ photo, words: Promise.resolve(read) });
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const job = (change: Partial<PageCaptureJob>) =>
    ({ bookId: 'b1', words: 'the waiting', page: 143, reason: '', photoCouldHelp: false, ...change }) as PageCaptureJob;

  async function open(inputs: Record<string, unknown> = {}) {
    voice.status.set('idle');
    TestBed.configureTestingModule({
      imports: [PhotoQuoteModal],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.overrideComponent(PhotoQuoteModal, {
      set: { providers: [{ provide: AssistantVoiceService, useValue: voice }] },
    });
    TestBed.inject(AssistantStatusService).voiceAvailable.set(true);
    fixture = TestBed.createComponent(PhotoQuoteModal);
    for (const [name, value] of Object.entries({ reading: reading(), page: 143, ...inputs })) {
      fixture.componentRef.setInput(name, value);
    }
    said = [];
    saved = [];
    checked = [];
    fixture.componentInstance.say.subscribe((value) => said.push(value));
    fixture.componentInstance.save.subscribe((value) => saved.push(value));
    fixture.componentInstance.checked.subscribe((value) => checked.push(value));
    await settle();
  }

  it('speaking and saving is one button: it waits for the words and sends them', async () => {
    await open({ ai: true });
    el('page-capture-record')!.click();
    await settle();
    expect(el('page-capture-timer')!.textContent).toContain('1:05');

    el('page-capture-save')!.click();
    await settle();
    expect(said).toEqual([]);
    voice.status.set('idle');
    voice.onTranscript!('the waiting line');
    expect(said).toEqual([{ words: 'the waiting line', spoken: true, page: null }]);
  });

  it('typed words go with a typed page', async () => {
    await open({ ai: true });
    fixture.componentInstance.words.set(' keep the first idea ');
    fixture.componentInstance.setPage('21');
    await settle();
    el('page-capture-save')!.click();
    expect(said).toEqual([{ words: 'keep the first idea', spoken: false, page: 21 }]);
  });

  it('does not offer to listen when the server cannot transcribe', async () => {
    await open({ ai: true });
    TestBed.inject(AssistantStatusService).voiceAvailable.set(false);
    await settle();
    expect(el('page-capture-record')).toBeNull();
    expect(el('page-capture-words')).not.toBeNull();
  });

  it('without AI a sentence is marked on the page, and saved with the comment and the page', async () => {
    await open();
    expect(el('photo-quote-save')).toBeNull();
    const all = fixture.nativeElement.querySelectorAll('.page-sentence') as NodeListOf<HTMLButtonElement>;
    expect([...all].map((button) => button.getAttribute('aria-label'))).toEqual(['They waited by the fjord.', 'Nobody came.']);

    all[0].click();
    await settle();
    expect(el<HTMLTextAreaElement>('photo-quote-text')!.value).toBe('They waited by the fjord.');
    expect(all[0].getAttribute('aria-pressed')).toBe('true');
    fixture.componentInstance.comment.set('The waiting again');
    await settle();
    expect(el<HTMLInputElement>('photo-quote-page-number')!.value).toBe('143');
    el('photo-quote-save')!.click();
    expect(saved).toEqual([{ text: 'They waited by the fjord.', comment: 'The waiting again', page: 143 }]);
  });

  it('asks for the words when no text could be read', async () => {
    await open({ reading: reading([]) });
    expect(title()).toBe('Write the words to keep');
    fixture.componentInstance.quote.set('Nobody came.');
    await settle();
    el('photo-quote-save')!.click();
    expect(saved[0].text).toBe('Nobody came.');
  });

  it('follows the capture: finding, then the kept quote', async () => {
    await open({ ai: true, job: job({ state: 'working' }) });
    expect(title()).toBe('Finding the passage…');
    fixture.componentRef.setInput('job', job({ state: 'saved', note: { selectedText: 'Nobody came.', content: 'Sad.' } as Note }));
    await settle();
    expect(title()).toBe('Kept');
    expect(el('capture-kept-quote')!.textContent).toBe('Nobody came.');
    expect(fixture.componentInstance.shown()).toEqual({ from: 5, to: 6 });
  });

  it('hands a passage that was not found to marking, with the words as the comment', async () => {
    await open({ ai: true, job: job({ state: 'needs-you', reason: 'Nostos could not tell which passage you meant.' }) });
    expect(el('capture-panel')!.textContent).toContain('could not tell which passage');
    el('page-capture-by-hand')!.click();
    await settle();
    expect(title()).toBe('Click the sentence to keep');
    expect(fixture.componentInstance.comment()).toBe('the waiting');
  });

  it('lets a quote AI read be put right beside the photo', async () => {
    await open({ ai: true, job: job({ state: 'check', note: { selectedText: 'Nobody carne.', content: '' } as Note }) });
    expect(el('page-check-done')!.textContent).toContain('Looks right');
    fixture.componentInstance.checkedQuote.set('Nobody came.');
    await settle();
    expect(el('page-check-done')!.textContent).toContain('Save changes');
    el('page-check-done')!.click();
    expect(checked).toEqual(['Nobody came.']);
  });

  it('starts again with a new photo', async () => {
    await open();
    fixture.componentInstance.tap(0);
    fixture.componentRef.setInput('reading', reading());
    await settle();
    expect(fixture.componentInstance.marked()).toBeNull();
    expect(fixture.componentInstance.quote()).toBe('');
  });
});

const paperBook = {
  id: 'b1',
  title: 'The Valley Road',
  type: 'physical',
  pageCount: 320,
  language: 'sv',
  lastLocation: '{"page":143}',
  progressPercent: 44,
  hasFile: false,
  collectionIds: [],
} as unknown as Book;

describe('BookDetail photo quote (issue #1292)', () => {
  let fixture: ComponentFixture<BookDetail>;
  let httpMock: HttpTestingController;

  const el = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLElement | null;

  async function setup(initial: Book) {
    await configure();
    await fillPage(initial);
  }

  async function configure() {
    await TestBed.configureTestingModule({
      imports: [BookDetail],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'b1' })) } },
        { provide: PageOcrService, useValue: new FakeOcr() },
      ],
    }).compileComponents();
  }

  async function fillPage(initial: Book) {
    httpMock = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(BookDetail);
    await fixture.whenStable();
    fixture.detectChanges();
    httpMock.expectOne('/api/books/b1').flush(initial);
    httpMock.expectOne(bookNotes).flush(notesPage([]));
    httpMock.expectOne('/api/collections').flush([]);
    httpMock.match(brainReads).forEach((request) => request.flush([]));
    fixture.detectChanges();
  }

  afterEach(() => {
    httpMock.match(brainReads).forEach((request) => !request.cancelled && request.flush([]));
    httpMock.verify();
  });

  it('is offered only on a paper book', async () => {
    await setup({ ...paperBook, type: 'ebook', hasFile: true, fileName: 'x.epub' } as Book);
    expect(el('[data-testid="photo-quote-button"]')).toBeNull();
  });

  it('saves the quote as a highlight on the paper book at the page, from a photo', async () => {
    await setup(paperBook);
    expect(el('[data-testid="photo-quote-button"]')).not.toBeNull();
    const input = el('[data-testid="photo-quote-input"]') as HTMLInputElement;
    expect(input.getAttribute('accept')).toBe('image/*');
    expect(input.getAttribute('capture')).toBe('environment');

    fixture.componentInstance.openCapture({ photo, words: Promise.resolve(words) });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.photoQuoteLanguage()).toBe('swe');

    fixture.componentInstance.savePhotoQuote({ text: 'They waited by the fjord.', comment: '', page: 143 });

    const post = httpMock.expectOne((r) => r.method === 'POST' && r.url === '/api/books/b1/notes');
    expect(post.request.body).toEqual({
      content: '',
      selectedText: 'They waited by the fjord.',
      captureSource: 'photo',
      sourceAnchorKind: 'physical_page',
      sourceAnchorValue: '143',
      anchorVerified: false,
    });
    post.flush({ id: 'n1' });
    httpMock.expectOne(bookNotes).flush(notesPage([]));
    fixture.detectChanges();
    expect(fixture.componentInstance.capture()).toBeNull();
  });

  it('with AI on, asks what to keep first, and an ebook offers it too (issue #2078)', async () => {
    await configure();
    TestBed.inject(LibraryPreferencesService).assistantEnabled.set(true);
    TestBed.inject(AssistantStatusService).available.set(true);
    await fillPage({ ...paperBook, type: 'ebook', hasFile: true, fileName: 'x.epub' } as Book);
    expect(el('[data-testid="photo-quote-button"]')).not.toBeNull();

    const input = document.createElement('input');
    Object.defineProperty(input, 'files', { value: [photo] });
    fixture.componentInstance.onPhotoQuoteChosen({ target: input } as unknown as Event);
    fixture.detectChanges();
    expect(el('[data-testid="page-capture-words"]')).not.toBeNull();
    expect(el('[data-testid="photo-quote-page-number"]')).toBeNull();
  });
});
