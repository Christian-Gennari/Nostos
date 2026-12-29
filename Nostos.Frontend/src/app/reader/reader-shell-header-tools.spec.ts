import { Component, input, output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';

import { ReaderShell } from './reader-shell.component';
import { BrowserVoice } from './read-aloud/browser-voice';
import { EpubReader } from './epub-reader/epub-reader.component';
import { PdfReader } from './pdf-reader/pdf-reader.component';
import { AudioReader } from './audio-reader/audio-reader.component';
import { BooksService } from '../core/services/books.service';
import { NotesService } from '../core/services/notes.service';
import { TopicsService } from '../core/services/topics.service';
import { TopicAutocompleteService } from '../ui/topic-autocomplete-panel/topic-autocomplete.service';
import { DeploymentCapabilitiesService } from '../core/services/deployment-capabilities.service';
import { createDeploymentCapabilitiesServiceMock } from '../core/services/deployment-capabilities.testing';
import { DeploymentCapabilities } from '../core/dtos/deployment-capabilities.dtos';
import { AssistantService } from '../ui/assistant/assistant.service';
import { BrainStateService } from '../brain/brain-state.service';
import { BrainTopicSuggestionsService } from '../brain/brain-topic-suggestions.service';

@Component({ standalone: true, template: '' })
class BlankComponent {}

@Component({ selector: 'app-epub-reader', standalone: true, template: '' })
class EpubReaderStub {
  bookId = input.required<string>();
  book = input<unknown>(null);
  highlightColour = input<unknown>(null);
  notes = input<unknown>(null);
  noteCreated = output<unknown>();
  noteLocated = output<unknown>();
  selectionCaptured = output<unknown>();
  selectionAnchored = output<unknown>();
  selectionTouchRect = output<unknown>();
  selectionDismissed = output<void>();
  commitFailed = output<unknown>();
  exitRequested = output<void>();
  searchRequested = output<void>();
  surfaceInteracted = output<void>();
  highlightActivated = output<unknown>();
}

@Component({ selector: 'app-pdf-reader', standalone: true, template: '' })
class PdfReaderStub {
  bookId = input.required<string>();
  initialLocation = input<string | null>(null);
  language = input<string | null>(null);
  highlightColour = input<unknown>(null);
  notes = input<unknown>(null);
  noteCreated = output<unknown>();
  selectionCaptured = output<unknown>();
  selectionAnchored = output<unknown>();
  selectionDismissed = output<void>();
  commitFailed = output<unknown>();
  surfaceInteracted = output<void>();
}

@Component({ selector: 'app-audio-reader', standalone: true, template: '' })
class AudioReaderStub {
  bookId = input.required<string>();
  book = input<unknown>(null);
  contentsRequested = output<void>();
}

const epubBook = {
  id: 'book-1',
  title: 'An EPUB book',
  type: 'epub',
  hasFile: true,
  fileName: 'book-1.epub',
  lastLocation: null,
};

const pdfBook = {
  id: 'book-1',
  title: 'A PDF book',
  type: 'pdf',
  hasFile: true,
  fileName: 'book-1.pdf',
  lastLocation: null,
};

const pdfWithAudiobook = {
  ...pdfBook,
  otherEditions: [{ id: 'book-2', type: 'audiobook', progressPercent: 0, hasFile: true }],
};

const audioBook = {
  id: 'book-1',
  title: 'An audio book',
  type: 'audio',
  hasFile: true,
  fileName: 'book-1.m4b',
  lastLocation: null,
};

const cloudCapabilities: DeploymentCapabilities = {
  deploymentMode: 'Cloud',
  requiresAuthentication: true,
  canConfigureAiProvider: false,
  managedAi: true,
  managedVoiceTranscription: true,
  usesCloudStorage: true,
  supportsLocalBackupConfiguration: false,
  supportsPrivateNetworkAccess: false,
  supportsEreaderAccess: true,
  usageMeteringAvailable: true,
  accountManagementUrl: 'https://nostos.page/account',
  feedbackUrl: 'https://nostos.page/feedback?from=settings',
};

const selfHostedCapabilities: DeploymentCapabilities = {
  ...cloudCapabilities,
  deploymentMode: 'SelfHosted',
  managedAi: false,
  usesCloudStorage: false,
  supportsLocalBackupConfiguration: true,
  supportsPrivateNetworkAccess: true,
  usageMeteringAvailable: false,
  accountManagementUrl: null,
  feedbackUrl: null,
};

/**
 * The Reader is its own shell, so this spec renders the real ReaderShell. The
 * book request fails first (that state also renders the header), then the
 * format is set directly so the header is exercised without loading a real
 * document.
 *
 * The contract: the header holds the same four tools at every width —
 * Contents, Notes, View settings (EPUB/PDF) and More — and More holds the
 * once-a-session tools: search, read aloud, another edition, feedback.
 */
describe('ReaderShell header tools', () => {
  let capabilities: DeploymentCapabilities;

  beforeEach(async () => {
    capabilities = cloudCapabilities;

    const paramMap$ = new BehaviorSubject(convertToParamMap({ id: 'book-1' }));
    const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));

    TestBed.overrideComponent(ReaderShell, {
      remove: { imports: [EpubReader, PdfReader, AudioReader], providers: [BrainTopicSuggestionsService] },
      add: {
        imports: [EpubReaderStub, PdfReaderStub, AudioReaderStub],
        // The notes panel's topic suggestions talk to Ask Nostos; not under test here.
        providers: [{ provide: BrainTopicSuggestionsService, useValue: { namesFor: () => [], stateFor: () => 'off' } }],
      },
    });

    await TestBed.configureTestingModule({
      imports: [ReaderShell],
      providers: [
        provideRouter([{ path: 'read/:id', component: BlankComponent }]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: convertToParamMap({ id: 'book-1' }),
              queryParamMap: convertToParamMap({}),
            },
            paramMap: paramMap$.asObservable(),
            queryParamMap: queryParamMap$.asObservable(),
          },
        },
        {
          provide: BooksService,
          useValue: {
            get: vi.fn(() => throwError(() => new Error('boom'))),
            updateProgress: vi.fn(() => of(null)),
          },
        },
        {
          provide: NotesService,
          useValue: { list: vi.fn(() => of([])), browse: vi.fn(() => of({ items: [], totalCount: 0 })) },
        },
        { provide: TopicsService, useValue: { list: vi.fn(() => of([])) } },
        {
          provide: BrainStateService,
          useValue: { topics: signal([]), lookup: signal(new Map()), ensureLoaded: vi.fn(), ensureTopicsLoaded: vi.fn(), refresh: vi.fn() },
        },
        { provide: TopicAutocompleteService, useValue: { setTopics: vi.fn() } },
        {
          provide: AssistantService,
          useValue: {
            requestSurfaceOpen: vi.fn(),
            isOpen: vi.fn(() => false),
            surfaceAvailable: vi.fn(() => true),
            capturedNoteId: vi.fn(() => null),
          },
        },
        {
          provide: DeploymentCapabilitiesService,
          useValue: createDeploymentCapabilitiesServiceMock(() => of(capabilities)),
        },
      ],
    }).compileComponents();

    await TestBed.inject(Router).navigateByUrl('/read/book-1');
  });

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((node) => node.remove());
    vi.restoreAllMocks();
  });

  async function render(
    book: unknown = pdfBook,
    { loadError = null as string | null } = {},
  ): Promise<ComponentFixture<ReaderShell>> {
    const fixture = TestBed.createComponent(ReaderShell);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    fixture.componentInstance.book.set(book);
    fixture.componentInstance.loading.set(false);
    fixture.componentInstance.loadError.set(loadError);
    fixture.detectChanges();
    return fixture;
  }

  function headerTools(fixture: ComponentFixture<ReaderShell>): string[] {
    return Array.from(
      fixture.nativeElement.querySelectorAll('.reader-header-tools > button'),
      (button) => (button as HTMLElement).getAttribute('aria-label') ?? '',
    );
  }

  function moreButton(fixture: ComponentFixture<ReaderShell>): HTMLButtonElement | null {
    return fixture.nativeElement.querySelector('[data-testid="reader-more"]');
  }

  /** Opens More and returns the labels of its items, in order. */
  function openMore(fixture: ComponentFixture<ReaderShell>): string[] {
    moreButton(fixture)!.click();
    fixture.detectChanges();
    return Array.from(
      document.querySelectorAll('[data-testid="reader-more-menu"] .nostos-menu-item__label'),
      (label) => label.textContent?.trim() ?? '',
    );
  }

  function moreItem(testId: string): HTMLButtonElement | null {
    return document.querySelector(`[data-testid="reader-more-menu"] [data-testid="${testId}"]`);
  }

  function moreSectionLabels(): string[] {
    return Array.from(
      document.querySelectorAll('[data-testid="reader-more-menu"] .nostos-menu-label'),
      (label) => label.textContent?.trim() ?? '',
    );
  }

  it('holds Contents, Notes, View settings, one-tap Listen and More for a PDF with an audiobook', async () => {
    const fixture = await render(pdfWithAudiobook);

    expect(headerTools(fixture)).toEqual([
      'Contents',
      'Notes & highlights',
      'View settings',
      'Listen',
      'More reading tools',
    ]);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-header-listen"]')).not.toBeNull();
    // Nothing that used to sit in the header is still there.
    for (const id of ['reader-search-toggle', 'read-aloud-start', 'reader-switch-edition', 'reader-feedback']) {
      expect(fixture.nativeElement.querySelector(`[data-testid="${id}"]`)).toBeNull();
    }
  });

  it('keeps More free of duplicate Listen and paired-audiobook Switch edition items', async () => {
    const fixture = await render(pdfWithAudiobook);

    expect(openMore(fixture)).toEqual(['Search in book', 'Send feedback']);
    expect(moreSectionLabels()).toEqual([]);
    expect(moreItem('reader-listen')).toBeNull();
    expect(moreItem('reader-switch-edition')).toBeNull();
    expect(document.querySelectorAll('[data-testid="reader-more-menu"] hr').length).toBe(1);
  });

  it('opens the Listen chooser from the header with Read along, Full audiobook player, and optional Read aloud', async () => {
    const fixture = await render(pdfWithAudiobook);
    const shell = fixture.componentInstance;
    const start = vi.spyOn(shell.readAlong, 'start').mockImplementation(() => undefined);
    const stop = vi.spyOn(shell.readAlong, 'stop').mockImplementation(() => undefined);
    const listen = fixture.nativeElement.querySelector('[data-testid="reader-header-listen"]') as HTMLButtonElement;
    expect(listen.getAttribute('title')).toBe('Listen');
    expect(listen.getAttribute('aria-haspopup')).toBe('dialog');
    expect(listen.classList).not.toContain('active');

    listen.click();
    fixture.detectChanges();

    expect(shell.listenOpen()).toBe(true);
    expect(document.querySelector('#listen-dialog-title')?.textContent?.trim()).toBe('Listen');
    const row = document.querySelector('[data-testid="listen-dialog-audiobook"]') as HTMLButtonElement;
    expect(row.textContent).toContain('Read along with audiobook');
    expect(row.textContent).toContain('Plays alongside the page');
    const fullPlayer = document.querySelector('[data-testid="listen-dialog-full-player"]') as HTMLButtonElement;
    expect(fullPlayer).not.toBeNull();
    expect(fullPlayer.textContent).toContain('Open full audiobook player');
    expect(fullPlayer.textContent).toContain('Leave the text and listen in the full player');

    row.click();
    fixture.detectChanges();

    expect(start).toHaveBeenCalledWith('book-2', expect.objectContaining({ autoPlay: true }));
    expect(shell.listenOpen()).toBe(false);
    expect(document.querySelector('[data-testid="listen-dialog"]')).toBeNull();

    // Tapping header Listen while active stops listening directly without opening a dialog.
    shell.readAlong.active.set(true);
    fixture.detectChanges();
    expect(listen.classList).toContain('active');
    expect(listen.getAttribute('aria-haspopup')).toBeNull();
    listen.click();
    fixture.detectChanges();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(shell.listenOpen()).toBe(false);
  });

  it('switches to the full audiobook player from the Listen chooser', async () => {
    const fixture = await render(pdfWithAudiobook);
    const shell = fixture.componentInstance;
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    (fixture.nativeElement.querySelector('[data-testid="reader-header-listen"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    (document.querySelector('[data-testid="listen-dialog-full-player"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(shell.listenOpen()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/read', 'book-2'], { queryParams: undefined });
  });

  it('opens the filtered edition switcher when choosing Full audiobook player with multiple audiobooks', async () => {
    const fixture = await render({
      ...pdfBook,
      otherEditions: [
        { id: 'book-2', type: 'audiobook', progressPercent: 0, hasFile: true },
        { id: 'book-3', type: 'audiobook', progressPercent: 0, hasFile: true },
      ],
    });
    const shell = fixture.componentInstance;

    (fixture.nativeElement.querySelector('[data-testid="reader-header-listen"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    (document.querySelector('[data-testid="listen-dialog-full-player"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(shell.listenOpen()).toBe(false);
    expect(shell.switchEditionOpen()).toBe(true);
    expect(shell.switchEditionFilter()).toBe('audio');
  });

  it('starts Read aloud directly in one tap when there is no paired audiobook', async () => {
    vi.spyOn(BrowserVoice, 'isSupported').mockReturnValue(true);
    const fixture = await render(epubBook);
    const shell = fixture.componentInstance;
    shell.readAloud.attach({
      language: () => 'en',
      begin: async () => null,
      step: async () => null,
      upcoming: () => [],
      end: () => undefined,
      userMoved: signal(0),
    });
    fixture.detectChanges();
    const toggleReadAloud = vi.spyOn(shell, 'toggleReadAloud').mockResolvedValue(undefined);

    const listen = fixture.nativeElement.querySelector('[data-testid="reader-header-listen"]') as HTMLButtonElement;
    expect(listen).not.toBeNull();
    expect(listen.getAttribute('aria-haspopup')).toBeNull();

    listen.click();
    fixture.detectChanges();

    expect(toggleReadAloud).toHaveBeenCalledTimes(1);
    expect(shell.listenOpen()).toBe(false);
  });

  it('names the search shortcut under Search in book on a keyboard layout only', async () => {
    const fixture = await render(pdfWithAudiobook);
    const shell = fixture.componentInstance;
    vi.spyOn(shell, 'canSearch').mockReturnValue(true);

    shell.dockedLayout.set(false);
    expect(shell.searchHint()).toMatch(/^Shortcut (⌘F|Ctrl\+F)$/);
    shell.dockedLayout.set(true);
    expect(shell.searchHint()).toBeNull();

    (shell.canSearch as unknown as ReturnType<typeof vi.fn>).mockReturnValue(false);
    expect(shell.searchHint()).toBe('Available once the book has opened');
  });

  it('keeps search visible but disabled until the reader can search', async () => {
    const fixture = await render();
    openMore(fixture);

    const search = moreItem('reader-search-toggle')!;
    expect(search.getAttribute('aria-disabled')).toBe('true');
    expect(search.textContent).toContain('Available once the book has opened');
  });

  it('opens feedback in a new tab with the reader origin', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const fixture = await render();
    openMore(fixture);

    moreItem('reader-feedback')!.click();
    fixture.detectChanges();

    expect(open).toHaveBeenCalledWith(
      'https://nostos.page/feedback?from=reader',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('opens the non-audio edition dialog from More and closes the menu', async () => {
    const fixture = await render({
      ...pdfWithAudiobook,
      otherEditions: [
        { id: 'book-2', type: 'audiobook', progressPercent: 0, hasFile: true },
        { id: 'ebook-3', type: 'ebook', format: 'EPUB', fileName: 'book.epub', progressPercent: 0, hasFile: true },
      ],
    });
    const shell = fixture.componentInstance;
    expect(openMore(fixture)).toEqual(['Search in book', 'Switch to ebook', 'Send feedback']);
    expect(moreSectionLabels()).toEqual(['Switch edition']);
    expect(moreItem('reader-switch-edition')?.textContent).toContain('Leave PDF · pick up at this page');

    moreItem('reader-switch-edition')!.click();
    // A PDF reads its page text before the dialog opens.
    await fixture.whenStable();
    fixture.detectChanges();

    expect(shell.switchEditionOpen()).toBe(true);
    expect(shell.switchEditionFilter()).toBe('text');
    expect(shell.moreOpen()).toBe(false);
  });

  it('keeps chrome up while More is open, and a page tap only closes it', async () => {
    const fixture = await render();
    const shell = fixture.componentInstance;
    openMore(fixture);

    expect(shell.moreOpen()).toBe(true);
    expect(shell.chromeShown()).toBe(true);

    shell.handleSurfaceInteraction();
    fixture.detectChanges();

    expect(shell.moreOpen()).toBe(false);
    expect(shell.chromeVisible()).toBe(false);
  });

  it('gives audio Contents, Notes and More, with no reading-only items', async () => {
    const fixture = await render(audioBook);

    expect(headerTools(fixture)).toEqual(['Contents', 'Notes & highlights', 'More reading tools']);
    expect(openMore(fixture)).toEqual(['Send feedback']);
    expect(moreSectionLabels()).toEqual([]);
    expect(document.querySelectorAll('[data-testid="reader-more-menu"] hr').length).toBe(0);
  });

  it('still offers feedback when the book fails to load', async () => {
    const fixture = await render(pdfBook, { loadError: 'Could not open' });

    expect(headerTools(fixture)).toEqual(['More reading tools']);
    expect(openMore(fixture)).toEqual(['Send feedback']);
  });

  it('names Switch to another edition when there are multiple non-audio editions', async () => {
    const fixture = await render({
      ...pdfBook,
      otherEditions: [
        { id: 'ebook-2', type: 'ebook', format: 'EPUB', fileName: 'a.epub', progressPercent: 0, hasFile: true },
        { id: 'ebook-3', type: 'ebook', format: 'PDF', fileName: 'b.pdf', progressPercent: 0, hasFile: true },
      ],
    });

    expect(openMore(fixture)).toContain('Switch to another edition');
  });

  it('omits feedback on SelfHosted, and More with it when nothing else is left', async () => {
    capabilities = selfHostedCapabilities;
    const pdf = await render();
    expect(openMore(pdf)).toEqual(['Search in book']);
    expect(document.querySelectorAll('[data-testid="reader-more-menu"] hr').length).toBe(0);
    pdf.destroy();

    const audio = await render(audioBook);
    expect(headerTools(audio)).toEqual(['Contents', 'Notes & highlights']);
    expect(moreButton(audio)).toBeNull();
  });

  it('omits paired-ebook Switch edition from More on an audiobook, but keeps another audiobook edition', async () => {
    const pairedOnly = await render({
      ...audioBook,
      otherEditions: [{ id: 'ebook-2', type: 'ebook', format: 'EPUB', fileName: 'book.epub', progressPercent: 0, hasFile: true }],
    });

    expect(openMore(pairedOnly)).toEqual(['Send feedback']);
    expect(moreSectionLabels()).toEqual([]);
    expect(moreItem('reader-switch-edition')).toBeNull();
    pairedOnly.destroy();

    const withSecondAudio = await render({
      ...audioBook,
      otherEditions: [
        { id: 'ebook-2', type: 'ebook', format: 'EPUB', fileName: 'book.epub', progressPercent: 0, hasFile: true },
        { id: 'audio-2', type: 'audiobook', progressPercent: 0, hasFile: true },
      ],
    });
    expect(openMore(withSecondAudio)).toEqual(['Switch to audiobook', 'Send feedback']);
    expect(moreSectionLabels()).toEqual(['Switch edition']);
    expect(moreItem('reader-switch-edition')?.textContent).toContain('Stop audio · pick up at this spot');
    moreItem('reader-switch-edition')!.click();
    withSecondAudio.detectChanges();
    expect(withSecondAudio.componentInstance.switchEditionOpen()).toBe(true);
    expect(withSecondAudio.componentInstance.switchEditionFilter()).toBe('audio');
    withSecondAudio.destroy();
  });

  it('opens the Read the book chooser from the audio header Read button with Read along and Switch to ebook', async () => {
    const fixture = await render({
      ...audioBook,
      otherEditions: [
        { id: 'ebook-2', type: 'ebook', format: 'EPUB', fileName: 'book.epub', progressPercent: 0, hasFile: true },
      ],
    });
    const shell = fixture.componentInstance;
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    expect(headerTools(fixture)).toEqual([
      'Contents',
      'Notes & highlights',
      'Read',
      'More reading tools',
    ]);
    const read = fixture.nativeElement.querySelector('[data-testid="reader-header-read"]') as HTMLButtonElement;
    expect(read.getAttribute('title')).toBe('Read');
    expect(read.getAttribute('aria-haspopup')).toBe('dialog');

    read.click();
    fixture.detectChanges();

    expect(shell.readOpen()).toBe(true);
    expect(document.querySelector('#read-dialog-title')?.textContent?.trim()).toBe('Read the book');
    const readAlongRow = document.querySelector('[data-testid="read-dialog-read-along"]') as HTMLButtonElement;
    const switchEbookRow = document.querySelector('[data-testid="read-dialog-switch-ebook"]') as HTMLButtonElement;
    expect(readAlongRow.textContent).toContain('Read along with audio');
    expect(readAlongRow.textContent).toContain('Open the ebook and keep listening');
    expect(switchEbookRow.textContent).toContain('Switch to ebook');
    expect(switchEbookRow.textContent).toContain('Pause audio and read from this spot');

    // Choosing Read along with audio opens the paired ebook with live listenAlong handoff.
    readAlongRow.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(shell.readOpen()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(
      ['/read', 'ebook-2'],
      expect.objectContaining({ queryParams: expect.objectContaining({ listenAlong: 'book-1' }) }),
    );

    // Reopen and choose Switch to ebook: opens paired ebook without listenAlong.
    navigate.mockClear();
    read.click();
    fixture.detectChanges();
    (document.querySelector('[data-testid="read-dialog-switch-ebook"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(shell.readOpen()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/read', 'ebook-2'], undefined);
  });

  it('keeps dense read-along text sync off when the host does not advertise supportsBookSync', async () => {
    const cloudFixture = await render(epubBook);
    expect(cloudFixture.componentInstance.canSyncReadAlongText()).toBe(false);
    cloudFixture.destroy();
  });

  it('enables dense read-along text sync on EPUB and PDF when supportsBookSync is true and updates hints', async () => {
    capabilities = { ...selfHostedCapabilities, supportsBookSync: true };
    const selfHostedPdf = await render(pdfBook);
    expect(selfHostedPdf.componentInstance.canSyncReadAlongText()).toBe(true);
    selfHostedPdf.destroy();

    const selfHostedEpub = await render({
      ...epubBook,
      otherEditions: [{ id: 'book-2', type: 'audiobook', progressPercent: 0, hasFile: true }],
    });
    expect(selfHostedEpub.componentInstance.canSyncReadAlongText()).toBe(true);
    (selfHostedEpub.nativeElement.querySelector('[data-testid="reader-header-listen"]') as HTMLButtonElement).click();
    selfHostedEpub.detectChanges();
    expect(document.querySelector('[data-testid="listen-dialog-audiobook"]')?.textContent).toContain(
      'Plays alongside and marks the sentence it reads',
    );
    selfHostedEpub.destroy();
  });
});
