import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { ToastService } from '../../core/services/toast.service';
import { AssistantStatusService } from '../../ui/assistant/assistant-status.service';
import { AssistantVoiceService } from '../../ui/assistant/assistant-voice.service';
import { PageCaptureModal, PageCaptureWords } from './page-capture-modal.component';
import { PageCaptureRequest, PageCaptureService, opening } from './page-capture.service';
import { OcrWord, PageOcrService } from './page-ocr';

const words: OcrWord[] = 'Oh, the babe! Oh, the pure, innocent child! 21'
  .split(' ')
  .map((text, i) => ({ text, confidence: 90, paragraph: i < 8 ? 0 : 1, line: i < 8 ? 0 : 1 }));
const photo = new Blob(['jpeg'], { type: 'image/jpeg' });

const request: PageCaptureRequest = {
  bookId: 'b1',
  words: 'the babe line, he is mocking him',
  spoken: true,
  typedPage: null,
  currentPage: 18,
  pageCount: 136,
  paper: true,
};

describe('PageCaptureService (issue #2078)', () => {
  let service: PageCaptureService;
  let http: HttpTestingController;
  let toast: ToastService;
  let read: Promise<OcrWord[]>;

  beforeEach(() => {
    read = Promise.resolve(words);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: PageOcrService, useValue: { read: () => read } },
      ],
    });
    service = TestBed.inject(PageCaptureService);
    http = TestBed.inject(HttpTestingController);
    toast = TestBed.inject(ToastService);
  });

  afterEach(() => http.verify());

  async function start(change: Partial<PageCaptureRequest> = {}) {
    const done = service.capture(service.read(photo, 'eng'), { ...request, ...change });
    await new Promise((resolve) => setTimeout(resolve));
    return done;
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  it('sends the page text, the words and the printed page, never the photo', async () => {
    void start();
    await settle();
    const post = http.expectOne('/api/books/b1/page-captures');
    expect(post.request.body).toEqual({
      pageText: 'Oh, the babe! Oh, the pure, innocent child!\n\n21',
      words: 'the babe line, he is mocking him',
      page: 21,
      spoken: true,
      clientId: 'web',
      idempotencyKey: expect.any(String),
    });
    expect(service.jobs()[0].state).toBe('working');

    post.flush({ outcome: 'saved', note: { id: 'n1', content: 'Mocking.', selectedText: 'Oh, the babe!' } });
    await settle();
    expect(service.jobs()).toEqual([]);
    expect(service.changed()).toEqual({ bookId: 'b1', count: 1 });
    expect(toast.toasts()[0].message).toBe('Saved: “Oh, the babe!”');
  });

  it('Undo removes the saved quote', async () => {
    void start();
    await settle();
    http.expectOne('/api/books/b1/page-captures').flush({ outcome: 'saved', note: { id: 'n1', content: '', selectedText: 'Oh' } });
    await settle();
    toast.runAction(toast.toasts()[0]);
    const remove = http.expectOne('/api/notes/n1');
    expect(remove.request.method).toBe('DELETE');
    remove.flush(null);
    expect(service.changed()?.count).toBe(2);
  });

  it('a page the person typed wins, and an ebook has none', async () => {
    void start({ typedPage: 30 });
    void start({ paper: false });
    await settle();
    const pages = http.match('/api/books/b1/page-captures').map((post) => post.request.body.page);
    expect(pages).toEqual([30, null]);
  });

  it('keeps the words when the page cannot be placed or the request fails', async () => {
    void start();
    await settle();
    http.expectOne('/api/books/b1/page-captures').flush({ outcome: 'page_not_found', note: null });
    await settle();
    void start();
    await settle();
    http.expectOne('/api/books/b1/page-captures').error(new ProgressEvent('offline'));
    await settle();

    expect(service.jobs().map((job) => [job.state, job.words])).toEqual([
      ['needs-you', request.words],
      ['needs-you', request.words],
    ]);
    expect(service.jobs()[0].reason).toContain('another translation');
    service.discard(service.jobs()[0]);
    expect(service.jobs().length).toBe(1);
  });

  it('says that a capture waits, except on the page where it already shows', async () => {
    read = Promise.reject(new Error('no engine'));
    service.shownBook.set('b1');
    await start();
    expect(toast.toasts()).toEqual([]);
    service.shownBook.set('b2');
    await start();
    expect(toast.toasts().length).toBe(1);
  });

  it('an unreadable photo sends nothing and keeps the words', async () => {
    read = Promise.reject(new Error('no engine'));
    await start();
    expect(service.jobs()[0].state).toBe('needs-you');
  });

  it('shortens a long quote for the message', () => {
    expect(opening('one two three four five six seven eight')).toBe('one two three four five six seven…');
  });
});

describe('PageCaptureModal (issue #2078)', () => {
  let fixture: ComponentFixture<PageCaptureModal>;
  let saved: PageCaptureWords[];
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
  const el = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;

  beforeEach(async () => {
    voice.status.set('idle');
    TestBed.configureTestingModule({
      imports: [PageCaptureModal],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.overrideComponent(PageCaptureModal, {
      set: { providers: [{ provide: AssistantVoiceService, useValue: voice }] },
    });
    TestBed.inject(AssistantStatusService).voiceAvailable.set(true);
    fixture = TestBed.createComponent(PageCaptureModal);
    saved = [];
    fixture.componentInstance.save.subscribe((said) => saved.push(said));
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('Save while recording stops, waits for the words and saves them', () => {
    expect(el('page-capture-save').disabled).toBe(true);
    el('page-capture-record').click();
    fixture.detectChanges();
    expect(el('page-capture-timer').textContent).toContain('1:05');

    el('page-capture-save').click();
    expect(saved).toEqual([]);
    voice.status.set('idle');
    voice.onTranscript!('the babe line');
    expect(saved).toEqual([{ words: 'the babe line', spoken: true, page: null }]);
  });

  it('does not offer to listen when the server cannot transcribe', () => {
    TestBed.inject(AssistantStatusService).voiceAvailable.set(false);
    fixture.detectChanges();
    expect(el('page-capture-record')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Write which part of the page');
  });

  it('typed words save without a recording, with a typed page', () => {
    fixture.componentInstance.words.set(' keep the first idea ');
    fixture.componentInstance.setPage('21');
    fixture.detectChanges();
    el('page-capture-save').click();
    expect(saved).toEqual([{ words: 'keep the first idea', spoken: false, page: 21 }]);
  });

  it('hands the words to the manual selection', () => {
    let handed = '';
    fixture.componentInstance.byHand.subscribe((said) => (handed = said));
    fixture.componentInstance.words.set('the babe line');
    el('page-capture-by-hand').click();
    expect(handed).toBe('the babe line');
  });
});
