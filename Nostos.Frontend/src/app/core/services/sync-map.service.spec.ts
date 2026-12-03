import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';

import { SyncMapService } from './sync-map.service';
import { BookSyncStatusDto, SyncMapDocumentDto } from '../dtos/sync-map.dtos';

describe('SyncMapService', () => {
  let service: SyncMapService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(SyncMapService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('fetches status and triggers opt-in prepare on the expected routes', async () => {
    const statusPayload: BookSyncStatusDto = {
      status: 'NotStarted',
      stale: false,
      sttAvailable: true,
      completedChunks: 0,
      totalChunks: 0,
      cueCount: 0,
      coverageRatio: 0,
      etag: null,
      errorCode: null,
      errorMessage: null,
      updatedAtUtc: null,
      completedAtUtc: null,
    };

    const statusPromise = firstValueFrom(service.getStatus('epub-1', 'audio-1'));
    const statusReq = httpMock.expectOne((req) => req.url.endsWith('/books/epub-1/sync/audio-1/status'));
    expect(statusReq.request.method).toBe('GET');
    statusReq.flush(statusPayload);
    expect((await statusPromise).status).toBe('NotStarted');

    const preparePromise = firstValueFrom(
      service.prepare('epub-1', 'audio-1', { priorityAudioSeconds: 42, force: false }),
    );
    const prepareReq = httpMock.expectOne((req) => req.url.endsWith('/books/epub-1/sync/audio-1/prepare'));
    expect(prepareReq.request.method).toBe('POST');
    expect(prepareReq.request.body).toEqual({ priorityAudioSeconds: 42, force: false });
    prepareReq.flush({ ...statusPayload, status: 'Queued' });
    expect((await preparePromise).status).toBe('Queued');
  });

  it('fetches map with quoted If-None-Match header and handles 304 NotModified cleanly', async () => {
    const mapPayload: SyncMapDocumentDto = {
      version: 1,
      textBookId: 'epub-1',
      audioBookId: 'audio-1',
      textRevision: 't1',
      audioRevision: 'a1',
      generatorVersion: 'sync-v1',
      isPartial: false,
      totalAudioSeconds: 120,
      coverageRatio: 0.96,
      cues: [
        {
          startMs: 1000,
          endMs: 4000,
          spineIndex: 0,
          resourceHref: 'ch1.xhtml',
          startOffset: 0,
          endOffset: 16,
          globalStartOffset: 0,
          globalEndOffset: 16,
          confidence: 0.98,
        },
      ],
      gaps: [],
    };

    const fetchPromise = firstValueFrom(service.getMap('epub-1', 'audio-1'));
    const req1 = httpMock.expectOne((req) => req.url.endsWith('/books/epub-1/sync/audio-1/map'));
    expect(req1.request.headers.has('If-None-Match')).toBe(false);
    req1.flush(mapPayload, { headers: { ETag: '"etag-v1"' } });

    const first = await fetchPromise;
    expect(first.notModified).toBe(false);
    if (!first.notModified) {
      expect(first.etag).toBe('etag-v1');
      expect(first.map.cues).toHaveLength(1);
    }

    const cachedPromise = firstValueFrom(service.getMap('epub-1', 'audio-1', 'etag-v1'));
    const req2 = httpMock.expectOne((req) => req.url.endsWith('/books/epub-1/sync/audio-1/map'));
    expect(req2.request.headers.get('If-None-Match')).toBe('"etag-v1"');
    req2.flush(null, { status: 304, statusText: 'Not Modified' });

    const second = await cachedPromise;
    expect(second.notModified).toBe(true);
  });
});
