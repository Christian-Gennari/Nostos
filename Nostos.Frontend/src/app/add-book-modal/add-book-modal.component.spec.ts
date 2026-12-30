import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpEventType } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';

import { AddBookModal } from './add-book-modal.component';
import type { BookLookupMetadata } from '../core/dtos/book.dtos';
import { Book, BookLookupError, BooksService } from '../core/services/books.service';
import {
  BookUploadProgress,
  BookUploadService,
} from '../core/services/book-upload.service';
import { BookUploadStatusDto } from '../core/dtos/book-upload.dtos';
import { ToastService } from '../core/services/toast.service';


const collections = [
  { id: 'root', name: 'Root', parentId: null },
  { id: 'child', name: 'Child', parentId: 'root' },
  { id: 'other', name: 'Other', parentId: null },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('AddBookModal', () => {
  let component: AddBookModal;
  let fixture: ComponentFixture<AddBookModal>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AddBookModal],
    }).compileComponents();

    fixture = TestBed.createComponent(AddBookModal);
    component = fixture.componentInstance;
    // isOpen and collections are required inputs; provide them before the first
    // change detection so the constructor effect and template can read them.
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('collections', collections);
    await fixture.whenStable();
  });

  /**
   * Starts a resumable file run that stays active until the test resolves it,
   * with one progress report already on screen. Returns the handles the close
   * and stop paths are asserted through.
   */
  function startResumableUpload() {
    const books = TestBed.inject(BooksService);
    const createSpy = vi.spyOn(books, 'createOrMatch').mockReturnValue(
      of({
        book: { id: 'new-book', title: 'The Magic Mountain' } as unknown as Book,
        created: true,
      }),
    );
    const uploads = TestBed.inject(BookUploadService);
    vi.spyOn(uploads, 'supportsResumable').mockReturnValue(true);
    const stopSpy = vi.spyOn(uploads, 'stop').mockResolvedValue();
    const run = deferred<BookUploadStatusDto>();
    let report: ((progress: BookUploadProgress) => void) | null = null;
    const uploadSpy = vi.spyOn(uploads, 'upload').mockImplementation((_id, _file, options) => {
      report = options?.onProgress ?? null;
      report?.({ phase: 'uploading', percent: 22, uploadedBytes: 22, movedBytes: 22, totalBytes: 100 });
      return run.promise;
    });
    const closed = vi.fn();
    const added = vi.fn();
    component.closeModal.subscribe(closed);
    component.bookAdded.subscribe(added);

    component.form.title = 'The Magic Mountain';
    component.form.type = 'ebook';
    component.selectedFile.set(
      new File(['ebook'], 'magic-mountain.epub', { type: 'application/epub+zip' }),
    );
    fixture.detectChanges();
    component.submit();
    fixture.detectChanges();

    return {
      books,
      createSpy,
      uploads,
      stopSpy,
      uploadSpy,
      run,
      closed,
      added,
      report: (progress: BookUploadProgress) => report?.(progress),
    };
  }

  function pressBackdrop(element: HTMLElement, pointerId = 1): void {
    for (const type of ['pointerdown', 'pointerup'] as const) {
      const event = new Event(type, { bubbles: true }) as PointerEvent;
      Object.defineProperty(event, 'pointerId', { value: pointerId });
      element.dispatchEvent(event);
    }
  }

  it('adds another edition of the book it was opened from', async () => {
    const createSpy = vi
      .spyOn(TestBed.inject(BooksService), 'createOrMatch')
      .mockReturnValue(new Subject());
    fixture.componentRef.setInput('isOpen', false);
    await fixture.whenStable();
    fixture.componentRef.setInput('editionOf', {
      id: 'ebook-1',
      type: 'ebook',
      title: 'Notes from Underground',
      author: 'Fyodor Dostoevsky',
      collectionIds: ['child'],
      otherEditions: [],
    } as unknown as Book);
    fixture.componentRef.setInput('isOpen', true);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('h2').textContent.trim()).toBe('Add an edition');
    expect(fixture.nativeElement.querySelector('[data-testid="bulk-file-input"]')).toBeNull();
    expect(component.form.type).toBe('audiobook');

    component.submit();

    expect(createSpy.mock.calls[0][0]).toMatchObject({
      type: 'audiobook',
      title: 'Notes from Underground',
      author: 'Fyodor Dostoevsky',
      collectionIds: ['child'],
      editionOfBookId: 'ebook-1',
    });
  });

  it('is a native modal dialog labelled for assistive technology', () => {
    fixture.detectChanges();

    // The native dialog supplies the dialog role and modal semantics; the shell
    // forwards the label it was handed.
    const dialog = fixture.nativeElement.querySelector('dialog.modal-card') as HTMLDialogElement;
    expect(dialog).toBeTruthy();
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog.getAttribute('role')).toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Add a book');
  });

  it('uses DialogActions and canonical native buttons for the ordinary create footer', () => {
    fixture.detectChanges();

    const actions = fixture.nativeElement.querySelector('app-dialog-actions') as HTMLElement;
    const buttons = Array.from(actions.querySelectorAll('button')) as HTMLButtonElement[];
    const cancelButton = buttons.find((button) => button.textContent?.trim() === 'Cancel')!;
    const submitButton = buttons.find((button) => button.textContent?.trim() === 'Add to Library')!;

    expect(actions.classList).toContain('nostos-dialog-actions--footer');
    expect(cancelButton.type).toBe('button');
    expect(cancelButton.classList).toContain('nostos-button--secondary');
    expect(submitButton.type).toBe('submit');
    expect(submitButton.getAttribute('form')).toBe('add-book-form');
    expect(submitButton.classList).toContain('nostos-button--primary');
    expect(submitButton.disabled).toBe(true);
    expect(buttons.some((button) => button.textContent?.includes('Delete book'))).toBe(false);
  });

  it('projects the edit-only destructive action into the leading slot and preserves callbacks', () => {
    const deleteSpy = vi.fn();
    const closeSpy = vi.fn();
    component.deleteBook.subscribe(deleteSpy);
    component.closeModal.subscribe(closeSpy);
    fixture.componentRef.setInput('book', {
      id: 'b1',
      title: 'Meditations',
      type: 'physical',
      collectionIds: [],
    } as unknown as Book);
    fixture.detectChanges();

    const actions = fixture.nativeElement.querySelector('app-dialog-actions') as HTMLElement;
    const start = actions.querySelector('.nostos-dialog-actions__start') as HTMLElement;
    const deleteButton = Array.from(start.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Delete book'),
    ) as HTMLButtonElement;
    const cancelButton = Array.from(actions.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Cancel'),
    ) as HTMLButtonElement;

    expect(deleteButton).toBeTruthy();
    expect(deleteButton.type).toBe('button');
    expect(deleteButton.classList).toContain('nostos-button--danger');

    deleteButton.click();
    cancelButton.click();

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('emits closeModal on a native cancel request (Escape) while open', () => {
    const closeSpy = vi.fn();
    component.closeModal.subscribe(closeSpy);

    const dialog = fixture.nativeElement.querySelector('dialog.modal-card') as HTMLDialogElement;
    const event = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(event);

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not render a dialog while closed', () => {
    const closeSpy = vi.fn();
    component.closeModal.subscribe(closeSpy);
    fixture.componentRef.setInput('isOpen', false);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('dialog.modal-card')).toBeNull();
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('focuses the title input on open', async () => {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const title = fixture.nativeElement.querySelector('input[name="title"]');
    expect(document.activeElement).toBe(title);
  });

  it('opens the physical path around ISBN identification, without a hidden book upload', () => {
    component.startIntent('physical');
    fixture.detectChanges();

    const digitalFileInput = fixture.nativeElement.querySelector(
      'input[type="file"][accept*=".epub"]',
    );
    expect(digitalFileInput).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Identify by ISBN');
    expect(fixture.nativeElement.querySelector('#book-title')).toBeTruthy();
  });

  it.each([
    ['invalid-isbn', 400, 'Invalid ISBN. Enter a valid ISBN-10 or ISBN-13.'],
    ['not-found', 404, 'No book metadata found for this ISBN.'],
    [
      'unavailable',
      503,
      'Book metadata services are temporarily unavailable. Please try again.',
    ],
  ] as const)('shows a distinct ISBN lookup error for %s', (reason, status, expectedMessage) => {
    const books = TestBed.inject(BooksService);
    const toast = TestBed.inject(ToastService);
    vi.spyOn(books, 'lookup').mockReturnValue(
      throwError(() => new BookLookupError(reason, status)),
    );
    const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => undefined);

    component.form.isbn = '9780141183848';
    component.fetchMetadata();

    expect(errorToast).toHaveBeenCalledWith(expectedMessage);
    expect(component.isFetching()).toBe(false);
  });

  it('makes local upload the first visible task, then derives a compact review from the file', async () => {
    component.startIntent('upload');
    fixture.detectChanges();

    expect(component.awaitingLocalFile()).toBe(true);
    expect(fixture.nativeElement.querySelector('#book-title')).toBeNull();

    const input = fixture.nativeElement.querySelector(
      '.file-drop-zone--primary input[type="file"]',
    ) as HTMLInputElement;
    const file = new File(['ebook'], 'the-magic-mountain.epub', {
      type: 'application/epub+zip',
    });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.awaitingLocalFile()).toBe(false);
    expect(component.form.type).toBe('ebook');
    expect(component.form.title).toBe('the magic mountain');
    expect(fixture.nativeElement.querySelector('#book-title')).toBeTruthy();
    expect(fixture.nativeElement.textContent).toContain('the-magic-mountain.epub');
  });

  it('prefills title, author and language from an EPUB the server could read', () => {
    const books = TestBed.inject(BooksService);
    vi.spyOn(books, 'readFileMetadata').mockReturnValue(
      of({ title: 'Embedded Title', author: 'Embedded Author', language: 'French', pageCount: null }),
    );

    component.startIntent('upload');
    component.onFileSelected({
      target: { files: [new File(['ebook'], 'scan_final.epub', { type: 'application/epub+zip' })] },
    } as unknown as Event);

    expect(component.form.title).toBe('Embedded Title');
    expect(component.form.author).toBe('Embedded Author');
    expect(component.form.language).toBe('French');
  });

  it('keeps what the person already typed when the file has its own metadata', () => {
    const books = TestBed.inject(BooksService);
    vi.spyOn(books, 'readFileMetadata').mockReturnValue(
      of({ title: 'Embedded Title', author: 'Embedded Author', language: 'French', pageCount: null }),
    );

    component.startIntent('upload');
    component.form.title = 'My own title';
    component.form.author = 'My Author';
    component.form.language = 'Swedish';
    component.onFileSelected({
      target: { files: [new File(['ebook'], 'scan.epub', { type: 'application/epub+zip' })] },
    } as unknown as Event);

    expect(component.form.title).toBe('My own title');
    expect(component.form.author).toBe('My Author');
    expect(component.form.language).toBe('Swedish');
  });

  it('keeps the file name as the title when the file cannot be read', () => {
    const books = TestBed.inject(BooksService);
    vi.spyOn(books, 'readFileMetadata').mockReturnValue(throwError(() => new Error('no')));

    component.startIntent('upload');
    component.onFileSelected({
      target: { files: [new File(['pdf'], 'broken-file.pdf', { type: 'application/pdf' })] },
    } as unknown as Event);

    expect(component.form.title).toBe('broken file');
  });

  it('does not send an audio file to be read', () => {
    const books = TestBed.inject(BooksService);
    const readSpy = vi.spyOn(books, 'readFileMetadata');

    component.startIntent('upload');
    component.onFileSelected({
      target: { files: [new File(['audio'], 'ulysses.m4b', { type: 'audio/mp4' })] },
    } as unknown as Event);

    expect(readSpy).not.toHaveBeenCalled();
  });

  it('infers audiobook format from an uploaded audio file', () => {
    component.startIntent('upload');
    component.onFileSelected({
      target: { files: [new File(['audio'], 'ulysses.m4b', { type: 'audio/mp4' })] },
    } as unknown as Event);

    expect(component.form.type).toBe('audiobook');
    expect(component.form.title).toBe('ulysses');
  });

  it('keeps a provider-first manual draft intact when a cover is selected', () => {
    const books = TestBed.inject(BooksService);
    const createSpy = vi.spyOn(books, 'createOrMatch');
    const closeSpy = vi.fn();
    component.closeModal.subscribe(closeSpy);

    fixture.componentRef.setInput('sourceFirst', true);
    fixture.detectChanges();

    component.showManualMode();
    component.form.title = 'Unsaved draft';
    const cover = new File(['cover'], 'cover.jpg', { type: 'image/jpeg' });
    const objectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cover');

    component.onCoverSelected({
      target: { files: [cover] },
    } as unknown as Event);
    fixture.detectChanges();

    expect(component.sourceMode()).toBe(false);
    expect(component.flowIntent()).toBe('manual');
    expect(component.form.title).toBe('Unsaved draft');
    expect(component.selectedCover()).toBe(cover);
    expect(component.coverPreview()).toBe('blob:cover');
    expect(createSpy).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();

    objectUrlSpy.mockRestore();
  });

  it('does not reinitialize a manual draft when internal state changes', () => {
    fixture.componentRef.setInput('sourceFirst', true);
    fixture.detectChanges();

    component.showManualMode();
    component.form.title = 'Keep this draft';

    // Provider state now belongs to the source picker (a child of the source
    // step), so the shell's effect cannot see it at all. These are the internal
    // signals it still holds: none of them may re-read the external inputs.
    component.isFetching.set(true);
    component.existingWithFile.set({ id: 'b1', title: 'Meditations' } as unknown as Book);
    component.uploadError.set('A failed run is in flight');
    component.uploadProgress.set(42);
    fixture.detectChanges();

    expect(component.sourceMode()).toBe(false);
    expect(component.flowIntent()).toBe('manual');
    expect(component.form.title).toBe('Keep this draft');
  });

  it('keeps optional metadata behind one shallow More details disclosure', () => {
    fixture.detectChanges();

    const disclosure = fixture.nativeElement.querySelector(
      'details.metadata-disclosure',
    ) as HTMLDetailsElement;
    expect(disclosure).toBeTruthy();
    expect(disclosure.open).toBe(false);
    expect(disclosure.querySelectorAll('details')).toHaveLength(0);

    const text = disclosure.textContent;
    expect(text).toContain('Identity & contributors');
    expect(text).toContain('Publication');
    expect(text).toContain('Identifiers');
    expect(text).toContain('Library details');
    expect(disclosure.querySelector('#book-publisher')).toBeTruthy();
    expect(disclosure.querySelector('#book-personal-review')).toBeTruthy();
  });

  it('clears a chosen digital file when format changes to physical', () => {
    component.onTypeChange('ebook');
    component.selectedFile.set(
      new File(['ebook'], 'meditations.epub', { type: 'application/epub+zip' }),
    );

    component.onTypeChange('physical');

    expect(component.selectedFile()).toBeNull();
  });

  it('adds a hand-entered book without a file as a metadata-only ebook, never a paper copy', () => {
    const books = TestBed.inject(BooksService);
    const create = vi
      .spyOn(books, 'createOrMatch')
      .mockReturnValue(of({ book: { id: 'manual-new' } as unknown as Book, created: true }));

    // What the manual door leaves behind: no file chosen.
    expect(component.form.type).toBe('ebook');
    component.form.title = 'Meditations';

    component.submit();

    expect(create.mock.calls[0][0].type).toBe('ebook');
    expect(create.mock.calls[0][0].fileAttached).toBe(false);
  });

  it('takes the format from the attached file, so the file decides ebook or audiobook', () => {
    const books = TestBed.inject(BooksService);
    const create = vi
      .spyOn(books, 'createOrMatch')
      .mockReturnValue(of({ book: { id: 'file-new' } as unknown as Book, created: true }));
    vi.spyOn(books, 'uploadFile').mockReturnValue(new Subject<any>());

    component.form.title = 'Meditations';
    component.onFileSelected({
      target: { files: [new File(['audio'], 'meditations.mp3', { type: 'audio/mpeg' })] },
    } as unknown as Event);

    expect(component.form.type).toBe('audiobook');
    component.submit();

    expect(create.mock.calls[0][0].type).toBe('audiobook');
    expect(create.mock.calls[0][0].fileAttached).toBe(true);
  });

  it('never uploads a stale file when creating a physical book', () => {
    const books = TestBed.inject(BooksService);
    vi.spyOn(books, 'createOrMatch').mockReturnValue(of({ book: { id: 'physical-new' } as unknown as Book, created: true }));
    const uploadSpy = vi.spyOn(books, 'uploadFile');

    component.form.title = 'Physical Meditations';
    component.form.type = 'physical';
    component.selectedFile.set(new File(['stale'], 'stale.epub', { type: 'application/epub+zip' }));
    component.submit();

    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('allows only one create while the first add request is still in flight', () => {
    const books = TestBed.inject(BooksService);
    const createResult = new Subject<{ book: Book; created: boolean }>();
    const createSpy = vi.spyOn(books, 'createOrMatch').mockReturnValue(createResult);

    component.form.title = 'The Magic Mountain';
    component.form.type = 'physical';

    component.submit();
    component.submit();

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(component.isSubmitting()).toBe(true);

    createResult.error(new Error('create failed'));
    expect(component.isSubmitting()).toBe(false);
  });

  it('asks before closing while the legacy upload runs, and Stop ends the request', async () => {
    // #1265 stopped the modal from trapping the user for the whole upload. The
    // upload is still allowed to be ended, but closing now asks first (#1275).
    const books = TestBed.inject(BooksService);
    vi.spyOn(books, 'createOrMatch').mockReturnValue(of({ book: { id: 'new-book' } as unknown as Book, created: true }));
    const upload = new Subject<any>();
    vi.spyOn(books, 'uploadFile').mockReturnValue(upload);
    component.form.title = 'The Magic Mountain';
    component.form.type = 'ebook';
    component.selectedFile.set(new File(['ebook'], 'magic-mountain.epub', { type: 'application/epub+zip' }));
    const closed = vi.fn();
    component.closeModal.subscribe(closed);

    fixture.detectChanges();
    component.submit();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="add-book-upload-view"]')).toBeTruthy();
    expect(el.querySelector('input[name="title"]')).toBeNull();

    const close = el.querySelector('[data-testid="modal-close"]') as HTMLButtonElement;
    expect(close.disabled).toBe(false);
    close.click();
    fixture.detectChanges();

    expect(closed).not.toHaveBeenCalled();
    expect(el.querySelector('.confirm-modal-card')?.textContent).toContain('Stop the upload?');
    expect(upload.observed).toBe(true);

    (el.querySelector('.confirm-modal-card .btn-confirm') as HTMLButtonElement).click();
    fixture.detectChanges();

    await vi.waitFor(() => {
      expect(closed).toHaveBeenCalledTimes(1);
      expect(upload.observed).toBe(false);
      expect(el.querySelector('[data-testid="add-book-upload-view"]')).toBeNull();
    });
  });

  it('replaces the form with the focused upload view when the file starts moving', () => {
    startResumableUpload();
    const el = fixture.nativeElement as HTMLElement;
    const view = el.querySelector('[data-testid="add-book-upload-view"]') as HTMLElement;

    expect(view).toBeTruthy();
    expect(view.textContent).toContain('The Magic Mountain');
    expect(view.textContent).toContain('magic-mountain.epub');
    expect(view.querySelector('nostos-progress')).toBeTruthy();
    expect(view.textContent).toContain('Uploading… 22% · 22 B of 100 B');
    expect(el.querySelector('button[data-testid="add-book-upload-stop"]')).toBeTruthy();
    expect(el.querySelector('input[name="title"]')).toBeNull();
    expect(el.querySelector('input[name="author"]')).toBeNull();
  });

  it('asks before close, Escape, backdrop and Stop upload, and Keep open keeps the run', async () => {
    const { stopSpy, closed } = startResumableUpload();
    const el = fixture.nativeElement as HTMLElement;
    const question = () => el.querySelector('.confirm-modal-card') as HTMLElement | null;
    const cancel = (dialog: Element) => {
      const event = new Event('cancel', { cancelable: true });
      dialog.dispatchEvent(event);
      return event;
    };
    const keepOpen = () => {
      (el.querySelector('.confirm-modal-card .btn-cancel') as HTMLButtonElement).click();
      fixture.detectChanges();
    };
    const expectQuestion = () => {
      expect(question()?.textContent).toContain('Stop the upload?');
      expect(closed).not.toHaveBeenCalled();
    };

    (el.querySelector('[data-testid="modal-close"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expectQuestion();
    keepOpen();
    expect(component.isUploading()).toBe(true);
    expect(stopSpy).not.toHaveBeenCalled();

    cancel(el.querySelector('dialog.modal-card') as HTMLElement);
    fixture.detectChanges();
    await fixture.whenStable();
    expectQuestion();
    // A second cancel request answers the question, not the sheet underneath it.
    cancel(question()!);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(question()).toBeNull();
    expect(closed).not.toHaveBeenCalled();

    pressBackdrop(el.querySelector('dialog.modal-card') as HTMLElement);
    fixture.detectChanges();
    await fixture.whenStable();
    expectQuestion();
    keepOpen();
    expect(closed).not.toHaveBeenCalled();

    // The upload view replaces the footer: one Stop upload, no second Cancel.
    const footerCancel = Array.from(el.querySelectorAll('app-dialog-actions button')).find(
      (button) => button.textContent?.trim() === 'Cancel',
    );
    expect(footerCancel).toBeUndefined();
    const stop = Array.from(el.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Stop upload',
    ) as HTMLButtonElement;
    expect(stop).toBeTruthy();
    stop.click();
    fixture.detectChanges();
    expectQuestion();
    keepOpen();

    expect(stopSpy).not.toHaveBeenCalled();
    expect(component.uploadProgress()).toBe(22);
  });

  it('Stops the run through the service and closes with the saved book', async () => {
    const { stopSpy, closed, added } = startResumableUpload();
    const el = fixture.nativeElement as HTMLElement;

    (el.querySelector('[data-testid="add-book-upload-stop"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelector('.confirm-modal-card')?.textContent).toContain('Stop the upload?');

    (el.querySelector('.confirm-modal-card .btn-confirm') as HTMLButtonElement).click();
    fixture.detectChanges();

    await vi.waitFor(() => {
      expect(stopSpy).toHaveBeenCalledWith('new-book');
      expect(closed).toHaveBeenCalledTimes(1);
      expect(added).toHaveBeenCalledTimes(1);
    });
    expect(component.uploadProgress()).toBeNull();
    expect(component.isSubmitting()).toBe(false);
    expect(el.querySelector('[data-testid="add-book-upload-view"]')).toBeNull();
  });

  it('a reopened Add book starts clean even when the old run reports late', async () => {
    const { closed, report } = startResumableUpload();
    const el = fixture.nativeElement as HTMLElement;

    (el.querySelector('[data-testid="modal-close"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (el.querySelector('.confirm-modal-card .btn-confirm') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));

    fixture.componentRef.setInput('isOpen', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    await fixture.whenStable();

    // The stopped run's callback is still alive in the service; it must not
    // paint onto the fresh form.
    report({ phase: 'uploading', percent: 60, uploadedBytes: 60, movedBytes: 60, totalBytes: 100 });
    fixture.detectChanges();

    expect(component.uploadProgress()).toBeNull();
    expect(component.isUploading()).toBe(false);
    expect(el.querySelector('[data-testid="add-book-upload-view"]')).toBeNull();
    expect(el.querySelector('input[name="title"]')).toBeTruthy();
  });

  it('warns before leaving the page only while the file is uploading', async () => {
    const onAdd = vi.spyOn(window, 'addEventListener');
    const onRemove = vi.spyOn(window, 'removeEventListener');
    const { run } = startResumableUpload();

    const attached = onAdd.mock.calls.filter(([type]) => type === 'beforeunload');
    expect(attached).toHaveLength(1);
    const handler = attached[0][1] as (event: BeforeUnloadEvent) => void;

    const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    handler(event);
    expect(event.defaultPrevented).toBe(true);

    run.resolve({} as BookUploadStatusDto);
    await vi.waitFor(() => {
      expect(
        onRemove.mock.calls.some(
          ([type, listener]) => type === 'beforeunload' && listener === handler,
        ),
      ).toBe(true);
    });
    expect(component.isUploading()).toBe(false);
  });

  it('uses the resumable upload when the host advertises it', async () => {
    const books = TestBed.inject(BooksService);
    const create = vi.spyOn(books, 'createOrMatch').mockReturnValue(
      of({ book: { id: 'new-book' } as unknown as Book, created: true }),
    );
    const legacy = vi.spyOn(books, 'uploadFile');
    const uploads = TestBed.inject(BookUploadService);
    vi.spyOn(uploads, 'supportsResumable').mockReturnValue(true);
    const resumable = vi
      .spyOn(uploads, 'upload')
      .mockReturnValue(Promise.resolve({ state: 'Complete' } as never));

    component.form.title = 'The Magic Mountain';
    component.form.type = 'ebook';
    const file = new File(['ebook'], 'magic-mountain.epub', {
      type: 'application/epub+zip',
    });
    component.selectedFile.set(file);

    component.submit();

    await vi.waitFor(() => expect(resumable).toHaveBeenCalledTimes(1));
    expect(resumable).toHaveBeenCalledWith(
      'new-book',
      file,
      expect.objectContaining({ onProgress: expect.any(Function) }),
    );
    expect(legacy).not.toHaveBeenCalled();
    // The row stays visible while parts arrive; only the legacy whole-request
    // path needs UploadPending to hide an incomplete book.
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ fileUploadExpected: false, fileAttached: true }),
    );
  });

  it('shows resumable failure copy and keeps the created row for a retry', async () => {
    const books = TestBed.inject(BooksService);
    vi.spyOn(books, 'createOrMatch').mockReturnValue(
      of({ book: { id: 'new-book' } as unknown as Book, created: true }),
    );
    const uploads = TestBed.inject(BookUploadService);
    vi.spyOn(uploads, 'supportsResumable').mockReturnValue(true);
    vi.spyOn(uploads, 'upload').mockReturnValue(
      Promise.reject({ code: 'book_upload_expired', status: 410 }),
    );

    component.form.title = 'The Magic Mountain';
    component.form.type = 'ebook';
    component.selectedFile.set(
      new File(['ebook'], 'magic-mountain.epub', { type: 'application/epub+zip' }),
    );

    component.submit();

    await vi.waitFor(() => expect(component.uploadError()).toContain('expired'));
    expect(component.uploadError()).toContain('same file to resume');
    expect(component.hasPendingUpload()).toBe(true);
    expect(component.isSubmitting()).toBe(false);
  });

  it('hides the form while the file runs and never creates or uploads twice', () => {
    const books = TestBed.inject(BooksService);
    const createSpy = vi
      .spyOn(books, 'createOrMatch')
      .mockReturnValue(of({ book: { id: 'new-book' } as unknown as Book, created: true }));
    const uploadResult = new Subject<any>();
    const uploadSpy = vi.spyOn(books, 'uploadFile').mockReturnValue(uploadResult);

    component.form.title = 'The Magic Mountain';
    component.form.type = 'ebook';
    component.selectedFile.set(
      new File(['ebook'], 'magic-mountain.epub', { type: 'application/epub+zip' }),
    );

    fixture.detectChanges();
    component.submit();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(component.isSubmitting()).toBe(true);
    expect(el.querySelector('[data-testid="add-book-upload-view"]')).toBeTruthy();
    expect(el.querySelector('input[name="title"]')).toBeNull();
    expect(el.querySelector('button[type="submit"][form="add-book-form"]')).toBeNull();

    // Enter or a programmatic re-entry is still the same pending upload, never
    // a second create or a second file request.
    component.submit();

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy).toHaveBeenCalledTimes(1);
  });

  it('holds the new file back when the book already exists with its own file', () => {
    const books = TestBed.inject(BooksService);
    const existing = {
      id: 'existing',
      title: 'Meditations',
      hasFile: true,
      isbn: '9780140449334',
    } as unknown as Book;
    vi.spyOn(books, 'createOrMatch').mockReturnValue(of({ book: existing, created: false }));
    const uploadResult = new Subject<any>();
    const uploadSpy = vi.spyOn(books, 'uploadFile').mockReturnValue(uploadResult);

    component.form.title = 'Meditations (scan)';
    component.form.isbn = '978-0-14-044933-4';
    component.form.type = 'ebook';
    component.selectedFile.set(new File(['pdf'], 'meditations.pdf', { type: 'application/pdf' }));
    fixture.detectChanges();
    component.submit();
    fixture.detectChanges();

    expect(uploadSpy).not.toHaveBeenCalled();
    expect(component.isSubmitting()).toBe(false);
    const notice = fixture.nativeElement.querySelector('[data-testid="add-book-existing"]');
    expect(notice?.textContent).toContain('“Meditations” is already in your library with the same ISBN');

    (
      fixture.nativeElement.querySelector(
        '[data-testid="add-book-replace-existing"]',
      ) as HTMLButtonElement
    ).click();

    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy.mock.calls[0][0]).toBe('existing');
  });

  it('closes without touching the existing file when the user keeps it', () => {
    const books = TestBed.inject(BooksService);
    const existing = { id: 'existing', title: 'Meditations', hasFile: true } as unknown as Book;
    vi.spyOn(books, 'createOrMatch').mockReturnValue(of({ book: existing, created: false }));
    const uploadSpy = vi.spyOn(books, 'uploadFile');
    const closeSpy = vi.fn();
    component.closeModal.subscribe(closeSpy);

    component.form.title = 'Meditations';
    component.form.type = 'ebook';
    component.selectedFile.set(new File(['pdf'], 'meditations.pdf', { type: 'application/pdf' }));
    component.submit();
    component.keepExistingFile();

    expect(uploadSpy).not.toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('sends the file to an existing book that was still waiting for one', () => {
    const books = TestBed.inject(BooksService);
    const waiting = { id: 'waiting', title: 'Meditations', hasFile: false } as unknown as Book;
    vi.spyOn(books, 'createOrMatch').mockReturnValue(of({ book: waiting, created: false }));
    const uploadSpy = vi.spyOn(books, 'uploadFile').mockReturnValue(new Subject<any>());

    component.form.title = 'Meditations';
    component.form.type = 'ebook';
    component.selectedFile.set(new File(['epub'], 'm.epub', { type: 'application/epub+zip' }));
    component.submit();

    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(component.existingWithFile()).toBeNull();
  });

  it('says so instead of pretending to add a book that is already there', () => {
    const books = TestBed.inject(BooksService);
    const existing = { id: 'existing', title: 'Meditations', hasFile: false } as unknown as Book;
    vi.spyOn(books, 'createOrMatch').mockReturnValue(of({ book: existing, created: false }));
    const coverSpy = vi.spyOn(books, 'uploadCover');
    const infoSpy = vi.spyOn(TestBed.inject(ToastService), 'info');
    const closeSpy = vi.fn();
    component.closeModal.subscribe(closeSpy);

    component.form.title = 'Meditations';
    component.form.type = 'physical';
    component.selectedCover.set(new File(['img'], 'cover.png', { type: 'image/png' }));
    component.submit();

    expect(infoSpy).toHaveBeenCalledWith('“Meditations” is already in your library');
    expect(coverSpy).not.toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('retries a failed upload against the created book instead of creating another row', () => {
    const books = TestBed.inject(BooksService);
    const createdBook = { id: 'existing-row' } as unknown as Book;
    const createSpy = vi.spyOn(books, 'createOrMatch').mockReturnValue(of({ book: createdBook, created: true }));
    const firstUpload = new Subject<any>();
    const secondUpload = new Subject<any>();
    const uploadSpy = vi
      .spyOn(books, 'uploadFile')
      .mockReturnValueOnce(firstUpload)
      .mockReturnValueOnce(secondUpload);
    const file = new File(['ebook'], 'magic-mountain.epub', {
      type: 'application/epub+zip',
    });

    component.form.title = 'The Magic Mountain';
    component.form.type = 'ebook';
    component.selectedFile.set(file);

    component.submit();
    firstUpload.error({ status: 504 });
    fixture.detectChanges();

    expect(component.isSubmitting()).toBe(false);
    expect(component.uploadError()).toContain('timed out');
    expect(fixture.nativeElement.textContent).toContain('Try again');

    // The primary form action is also safe recovery: it must route back to the
    // already-created row rather than POST /api/books again.
    component.submit();

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy).toHaveBeenCalledTimes(2);
    expect(uploadSpy).toHaveBeenNthCalledWith(2, createdBook.id, file);
    expect(component.isSubmitting()).toBe(true);
    expect(component.uploadError()).toBeNull();
  });

  it("shows the host's own words when an upload meets a plan limit", () => {
    const books = TestBed.inject(BooksService);
    const createdBook = { id: 'limited-row' } as unknown as Book;
    vi.spyOn(books, 'createOrMatch').mockReturnValue(of({ book: createdBook, created: true }));
    const upload = new Subject<any>();
    vi.spyOn(books, 'uploadFile').mockReturnValue(upload);
    component.form.title = 'Middlemarch';
    component.form.type = 'ebook';
    component.selectedFile.set(new File(['ebook'], 'middlemarch.epub', { type: 'application/epub+zip' }));

    component.submit();
    upload.error({
      status: 403,
      error: {
        code: 'trial_upload_limit_reached',
        detail: 'Your free trial includes 25 uploaded files, and you have used them all. Subscribe to keep adding books.',
      },
    });

    expect(component.uploadError()).toBe(
      'Your free trial includes 25 uploaded files, and you have used them all. Subscribe to keep adding books.',
    );
  });

  it('renders the multi-select picker with the hierarchy intact', () => {
    fixture.detectChanges();
    const options = Array.from<Element>(
      fixture.nativeElement.querySelectorAll('app-collection-picker .option'),
    ).map((b) => b.textContent?.trim() ?? '');

    expect(options).toContain('Root');
    expect(options).toContain('Child');
    expect(options).toContain('Other');
  });

  it('preselects the book collection when editing', () => {
    fixture.componentRef.setInput('book', {
      id: 'b1',
      title: 'Meditations',
      collectionIds: ['child'],
    } as unknown as Book);
    fixture.detectChanges();

    expect(component.form.collectionIds).toEqual(['child']);
  });

  it('preselects EVERY membership when the book is in several collections', () => {
    // The defect this replaces: a single <select> could only show one of them.
    fixture.componentRef.setInput('book', {
      id: 'b1',
      title: 'Meditations',
      collectionIds: ['child', 'other'],
    } as unknown as Book);
    fixture.detectChanges();

    expect(component.form.collectionIds).toEqual(['child', 'other']);
  });

  it('unchecking the last collection leaves an empty set, not a stale one', () => {
    fixture.componentRef.setInput('book', {
      id: 'b1',
      title: 'Meditations',
      collectionIds: ['child'],
    } as unknown as Book);
    fixture.detectChanges();
    expect(component.form.collectionIds).toEqual(['child']);

    // Click the option that is actually selected (the picker sorts by name, so
    // index 0 is not it) and confirm the set empties rather than keeping a
    // stale id — the behaviour the old <select> could not express at all.
    const picker = fixture.nativeElement.querySelector('app-collection-picker');
    const checked = Array.from<HTMLInputElement>(picker.querySelectorAll('.option input[type=checkbox]')).find(
      (box) => box.checked,
    )!;
    checked.click();
    fixture.detectChanges();

    expect(component.form.collectionIds).toEqual([]);
  });

  it('does not break when the book references a stale collection id', () => {
    fixture.componentRef.setInput('book', {
      id: 'b1',
      title: 'Meditations',
      collectionIds: ['gone'],
    } as unknown as Book);
    fixture.detectChanges();

    expect(component.form.collectionIds).toEqual(['gone']);
    expect(fixture.nativeElement.querySelector('app-collection-picker')).toBeTruthy();
  });

  it('submits the membership set as the only collection field', async () => {
    const books = TestBed.inject(BooksService);
    const createSpy = vi
      .spyOn(books, 'createOrMatch')
      .mockReturnValue(of({ book: { id: 'new' } as unknown as Book, created: true }));
    fixture.detectChanges();

    component.form.title = 'Meditations';
    component.form.collectionIds = ['child', 'other'];
    component.submit();

    // No singular mirror is written any more — the column is gone, so sending
    // one would be a dead field on the wire.
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ collectionIds: ['child', 'other'] }),
    );
    expect(createSpy.mock.calls[0][0]).not.toHaveProperty('collectionId');
  });
  it('opens already knowing the book it was handed, and nothing is saved by that alone', async () => {
    const books = TestBed.inject(BooksService);
    const createSpy = vi.spyOn(books, 'createOrMatch');

    fixture.componentRef.setInput('isOpen', false);
    await fixture.whenStable();
    fixture.componentRef.setInput('prefill', {
      title: 'The Rings of Saturn',
      author: 'W. G. Sebald',
      isbn: '9780811214131',
      publishedDate: '1995',
    });
    fixture.componentRef.setInput('isOpen', true);
    await fixture.whenStable();

    expect(component.form.title).toBe('The Rings of Saturn');
    expect(component.form.author).toBe('W. G. Sebald');
    expect(component.form.isbn).toBe('9780811214131');
    expect(component.form.publishedDate).toBe('1995');
    // The title is ready for the catalogue search; the author would make it find nothing.
    expect(component.sourceQuery()).toBe('The Rings of Saturn');
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('reports the library book it produced, whether new or already there', () => {
    const books = TestBed.inject(BooksService);
    const created = vi.fn();
    component.bookCreated.subscribe(created);

    vi.spyOn(books, 'createOrMatch').mockReturnValue(
      of({ book: { id: 'new-book' } as unknown as Book, created: true }),
    );
    component.form.title = 'Middlemarch';
    component.form.type = 'physical';
    component.submit();
    expect(created).toHaveBeenLastCalledWith('new-book');

    vi.spyOn(books, 'createOrMatch').mockReturnValue(
      of({ book: { id: 'old-book', title: 'Middlemarch' } as unknown as Book, created: false }),
    );
    component.form.title = 'Middlemarch';
    component.form.type = 'physical';
    component.submit();
    expect(created).toHaveBeenLastCalledWith('old-book');
  });
});

describe('AddBookModal — Edit book (issue #1924)', () => {
  let component: AddBookModal;
  let fixture: ComponentFixture<AddBookModal>;

  /** The seeded Republic paper edition, with two sibling editions. */
  function republic(overrides: Partial<Book> = {}): Book {
    return {
      id: 'paper',
      title: 'The Republic',
      subtitle: null,
      author: 'Plato',
      editor: null,
      translator: 'Desmond Lee',
      narrator: null,
      description: 'Book blurb',
      type: 'physical',
      edition: '2nd edition',
      asin: null,
      duration: null,
      isbn: '9780140455113',
      publisher: 'Penguin Classics',
      placeOfPublication: null,
      publishedDate: '2003',
      pageCount: 416,
      language: 'en',
      categories: 'Philosophy, Classics',
      series: null,
      volumeNumber: null,
      firstPublished: null,
      editionDescription: null,
      editionSubtitle: null,
      editionTitle: null,
      editionCoverUrl: null,
      coverVersion: '1',
      createdAt: '2026-08-01T08:00:00Z',
      hasFile: false,
      fileName: null,
      coverUrl: '/api/books/paper/cover',
      collectionIds: [],
      lastLocation: null,
      progressPercent: 0,
      lastReadAt: null,
      rating: 0,
      isFavorite: false,
      personalReview: null,
      finishedAt: null,
      workId: 'w1',
      editionCount: 3,
      otherEditions: [
        {
          id: 'epub',
          type: 'ebook',
          progressPercent: 0,
          hasFile: true,
          fileName: 'republic.epub',
          edition: '2nd edition',
        },
        {
          id: 'audio',
          type: 'audiobook',
          progressPercent: 0,
          hasFile: true,
          fileName: null,
          duration: '11h 2m',
        },
      ],
      ...overrides,
    };
  }

  async function edit(book: Book): Promise<void> {
    fixture.componentRef.setInput('book', book);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const tabs = (): HTMLButtonElement[] =>
    Array.from(root().querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const chip = (label: string): HTMLButtonElement | undefined =>
    Array.from(root().querySelectorAll<HTMLButtonElement>('button.add-detail-chip')).find((button) =>
      button.textContent?.trim().includes(label),
    );
  const buttonByText = (text: string): HTMLButtonElement | undefined =>
    Array.from(root().querySelectorAll<HTMLButtonElement>('button')).find((button) =>
      button.textContent?.trim().includes(text),
    );

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [AddBookModal] }).compileComponents();
    fixture = TestBed.createComponent(AddBookModal);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('collections', collections);
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows two accessible tabs only for a book with several editions', async () => {
    await edit(republic());

    const tablist = root().querySelector('[role="tablist"]') as HTMLElement;
    expect(tablist).toBeTruthy();
    const [bookTab, editionTab] = tabs();
    expect(bookTab.querySelector('.edit-tab__title')?.textContent?.trim()).toBe('The book');
    expect(bookTab.querySelector('.edit-tab__hint')?.textContent?.trim()).toBe('all 3 editions');
    expect(editionTab.querySelector('.edit-tab__title')?.textContent?.trim()).toBe('This edition');
    expect(editionTab.querySelector('.edit-tab__hint')?.textContent?.trim()).toBe(
      'Physical · 2nd edition',
    );
    expect(bookTab.getAttribute('aria-selected')).toBe('true');
    expect(bookTab.getAttribute('tabindex')).toBe('0');
    expect(editionTab.getAttribute('tabindex')).toBe('-1');
    const panel = root().querySelector('#edit-panel-book') as HTMLElement;
    expect(panel.getAttribute('role')).toBe('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe('edit-tab-book');

    // Arrow keys move and select, moving focus with the selection.
    bookTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(editionTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(editionTab);
    expect(root().querySelector('#edit-panel-edition')).toBeTruthy();
    expect(root().querySelector('#edit-panel-book')).toBeNull();

    editionTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    fixture.detectChanges();
    expect(bookTab.getAttribute('aria-selected')).toBe('true');
    expect(root().querySelector('#edit-panel-book')).toBeTruthy();
  });

  it('gives a single-edition book one list with no tabs, book fields first', async () => {
    await edit(republic({ editionCount: 1, otherEditions: [] }));

    expect(root().querySelector('[role="tablist"]')).toBeNull();
    const title = root().querySelector('#book-title')!;
    const publisher = root().querySelector('#book-publisher')!;
    expect(title).toBeTruthy();
    expect(publisher).toBeTruthy();
    // Book fields (title) come before edition fields (publisher).
    expect(
      title.compareDocumentPosition(publisher) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The single list's description writes the book description field.
    expect(component.form.description).toBe('Book blurb');
  });

  it('shows only filled fields as inputs; a chip reveals its input and focuses it', async () => {
    await edit(republic());

    const title = root().querySelector('#book-title') as HTMLInputElement;
    expect(title).toBeTruthy();
    expect(root().querySelector('#book-description')).toBeTruthy();
    expect(root().querySelector('#book-genres')).toBeTruthy();
    // Empty optional fields are chips, not inputs.
    expect(root().querySelector('#book-subtitle')).toBeNull();
    const subtitleChip = chip('Subtitle');
    expect(subtitleChip).toBeTruthy();
    expect(subtitleChip!.getAttribute('aria-label')).toBe('Add Subtitle');

    subtitleChip!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const subtitle = root().querySelector('#book-subtitle') as HTMLInputElement;
    expect(subtitle).toBeTruthy();
    expect(document.activeElement).toBe(subtitle);
    expect(chip('Subtitle')).toBeUndefined();
  });

  it('shows narrator, duration and ASIN only for audiobooks, never pages or ISBN', async () => {
    await edit(
      republic({
        type: 'audiobook',
        editionCount: 1,
        otherEditions: [],
        narrator: 'Michael Scott',
        duration: '11h 2m',
        asin: 'B00REPUBLIC',
        isbn: null,
        pageCount: null,
      }),
    );

    expect(root().querySelector('#book-narrator')).toBeTruthy();
    expect(root().querySelector('#book-duration')).toBeTruthy();
    expect(root().querySelector('#book-asin')).toBeTruthy();
    expect(root().querySelector('#book-page-count')).toBeNull();
    expect(root().querySelector('#book-isbn')).toBeNull();
    expect(chip('Page count')).toBeUndefined();
    expect(chip('ISBN')).toBeUndefined();
    expect(chip('Narrator')).toBeUndefined();
  });

  it('offers page count and ISBN for non-audio formats, never narrator, duration or ASIN', async () => {
    await edit(republic({ pageCount: null, isbn: null, editionCount: 1, otherEditions: [] }));

    expect(root().querySelector('#book-narrator')).toBeNull();
    expect(root().querySelector('#book-duration')).toBeNull();
    expect(root().querySelector('#book-asin')).toBeNull();
    expect(chip('Narrator')).toBeUndefined();
    expect(chip('Duration')).toBeUndefined();
    expect(chip('ASIN')).toBeUndefined();

    // Page count and ISBN are allowed and still folded as chips while empty.
    expect(chip('Page count')).toBeTruthy();
    expect(chip('ISBN')).toBeTruthy();
    expect(root().querySelector('#book-page-count')).toBeNull();
    chip('Page count')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root().querySelector('#book-page-count')).toBeTruthy();
    expect(chip('ISBN')).toBeTruthy();
  });

  it('sends only changed fields and routes book and edition changes apart', async () => {
    const books = TestBed.inject(BooksService);
    const update = vi.spyOn(books, 'update').mockReturnValue(of(republic()));
    await edit(republic());

    // Untouched: no field is sent.
    component.submit();
    expect(update).toHaveBeenLastCalledWith('paper', {});
    component.isSubmitting.set(false);

    // Book fields vs edition fields.
    component.form.title = 'The Republic (revised)';
    component.form.description = '';
    component.form.editionDescription = 'A new blurb for this edition';
    component.form.placeOfPublication = 'London';
    component.form.collectionIds = ['root'];
    component.submit();

    const payload = update.mock.calls.at(-1)![1];
    expect(payload).toEqual({
      title: 'The Republic (revised)',
      description: '',
      editionDescription: 'A new blurb for this edition',
      placeOfPublication: 'London',
      collectionIds: ['root'],
    });
    // Untouched fields are absent, not sent with their loaded values.
    expect(payload).not.toHaveProperty('author');
    expect(payload).not.toHaveProperty('subtitle');
    expect(payload).not.toHaveProperty('publisher');
    expect(payload).not.toHaveProperty('translator');
    expect(payload).not.toHaveProperty('edition');
    expect(payload).not.toHaveProperty('pageCount');
    expect(payload).not.toHaveProperty('publishedDate');
  });

  it('routes the form description to the edition fields for a single-edition book', async () => {
    const books = TestBed.inject(BooksService);
    const update = vi.spyOn(books, 'update').mockReturnValue(of(republic()));
    await edit(republic({ editionCount: 1, otherEditions: [] }));

    component.form.description = 'The reader’s new synopsis';
    component.form.editionSubtitle = 'Not editable here';
    component.form.editionDescription = 'Not editable here';
    component.submit();

    expect(update).toHaveBeenLastCalledWith('paper', {
      description: 'The reader’s new synopsis',
    });
  });

  it('Fill in from ISBN fills only empty fields and puts the description on the edition when the book has one', async () => {
    const books = TestBed.inject(BooksService);
    const lookup = vi.spyOn(books, 'lookup').mockReturnValue(
      of({
        title: 'A Lookup Title',
        subtitle: 'A Lookup Subtitle',
        author: 'A Lookup Author',
        editor: 'A Lookup Editor',
        translator: 'A Lookup Translator',
        narrator: null,
        description: 'A Lookup Blurb',
        isbn: '9780140455113',
        asin: null,
        duration: null,
        publisher: 'A Lookup Publisher',
        placeOfPublication: 'London',
        publishedDate: '2004',
        edition: '3rd edition',
        pageCount: 500,
        language: 'English',
        categories: 'Lookup Genres',
        series: 'Lookup Series',
        volumeNumber: null,
        collectionIds: [],
        rating: 0,
        isFavorite: false,
        personalReview: null,
        finishedAt: null,
      } as BookLookupMetadata),
    );
    await edit(republic());
    tabs()[1].click();
    fixture.detectChanges();

    const fill = root().querySelector('.edit-isbn-fill') as HTMLButtonElement;
    expect(fill.textContent?.trim()).toBe('Fill in from ISBN');
    fill.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(lookup).toHaveBeenCalledWith('9780140455113');
    // Book fields with a value were left alone; empty book fields were filled.
    expect(component.form.title).toBe('The Republic');
    expect(component.form.author).toBe('Plato');
    expect(component.form.description).toBe('Book blurb');
    expect(component.form.categories).toBe('Philosophy, Classics');
    expect(component.form.subtitle).toBe('A Lookup Subtitle');
    expect(component.form.series).toBe('Lookup Series');
    // The book already had a description, so the lookup blurb goes on the edition.
    expect(component.form.editionDescription).toBe('A Lookup Blurb');
    // Edition fields: only empty ones were filled.
    expect(component.form.translator).toBe('Desmond Lee');
    expect(component.form.publisher).toBe('Penguin Classics');
    expect(component.form.publishedDate).toBe('2003');
    expect(component.form.edition).toBe('2nd edition');
    expect(component.form.pageCount).toBe(416);
    expect(component.form.language).toBe('en');
    expect(component.form.editor).toBe('A Lookup Editor');
    expect(component.form.placeOfPublication).toBe('London');

    const status = root().querySelector('.edit-lookup-status')?.textContent ?? '';
    expect(status).toContain('Filled in:');
    expect(status).toContain('subtitle');
    expect(status).toContain('about this edition');
    expect(status).toContain('editor');
    expect(status).toContain('place');
    expect(status).toContain('series');
    expect(status).not.toContain('publisher');
    expect(status).not.toContain('pages');
  });

  it('Fill in from ISBN puts the blurb on the book description when the book has none, without replacing the reader’s words', async () => {
    const books = TestBed.inject(BooksService);
    vi.spyOn(books, 'lookup').mockReturnValue(
      of({
        title: 'A Lookup Title',
        subtitle: null,
        author: 'Plato',
        editor: null,
        translator: null,
        narrator: null,
        description: 'A Lookup Blurb',
        isbn: '9780140455113',
        asin: null,
        duration: null,
        publisher: null,
        placeOfPublication: null,
        publishedDate: null,
        edition: null,
        pageCount: null,
        language: null,
        categories: null,
        series: null,
        volumeNumber: null,
        collectionIds: [],
      } as BookLookupMetadata),
    );
    await edit(
      republic({
        description: null,
        translator: null,
        publisher: null,
        publishedDate: null,
        edition: null,
        pageCount: null,
        language: null,
        categories: null,
        isbn: '9780140455113',
      }),
    );
    tabs()[1].click();
    fixture.detectChanges();

    (root().querySelector('.edit-isbn-fill') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(component.form.description).toBe('A Lookup Blurb');
    expect(component.form.editionDescription).toBe('');

    // Now the reader has written their own description: the lookup must not replace it.
    component.form.description = 'The reader’s own words';
    component.form.editionDescription = '';
    (root().querySelector('.edit-isbn-fill') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(component.form.description).toBe('The reader’s own words');
    expect(component.form.editionDescription).toBe('A Lookup Blurb');
  });

  it('focuses an empty ISBN field before looking up', async () => {
    const books = TestBed.inject(BooksService);
    const lookup = vi.spyOn(books, 'lookup');
    await edit(republic({ isbn: null }));
    tabs()[1].click();
    fixture.detectChanges();

    (root().querySelector('.edit-isbn-fill') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(lookup).not.toHaveBeenCalled();
    const isbn = root().querySelector('#book-isbn') as HTMLInputElement;
    expect(isbn).toBeTruthy();
    expect(document.activeElement).toBe(isbn);
  });

  it('Change cover uploads through the books service and emits the refreshed book', async () => {
    const books = TestBed.inject(BooksService);
    const upload = vi
      .spyOn(books, 'uploadCover')
      .mockReturnValue(of({ type: HttpEventType.Response }));
    const refreshed = republic({ coverVersion: '2' });
    vi.spyOn(books, 'get').mockReturnValue(of(refreshed));
    const updated = vi.fn();
    component.bookUpdated.subscribe(updated);
    await edit(republic());
    tabs()[1].click();
    fixture.detectChanges();

    const input = root().querySelector(
      '.edit-edition-head input[type="file"]',
    ) as HTMLInputElement;
    const file = new File(['cover'], 'cover.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(buttonByText('Change cover')).toBeTruthy();
    expect(upload).toHaveBeenCalledWith('paper', file);
    expect(updated).toHaveBeenCalledWith(refreshed);
    // The updated same-book input must not wipe the draft.
    expect(component.form.title).toBe('The Republic');
  });

  it('removes the Library record card, Book type control, Harvard notes and review field in edit mode', async () => {
    await edit(republic());

    expect(root().querySelector('app-add-book-file-step')).toBeNull();
    expect(root().textContent).not.toContain('Library record');
    expect(root().textContent).not.toContain('Edit metadata');
    expect(root().textContent).not.toContain('Book type');
    expect(root().textContent).not.toContain('(Harvard)');
    expect(root().querySelector('#book-personal-review')).toBeNull();
    expect(root().querySelector('details.metadata-disclosure')).toBeNull();
  });
});
