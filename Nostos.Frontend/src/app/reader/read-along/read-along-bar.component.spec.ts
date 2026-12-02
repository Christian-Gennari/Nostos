import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';

import { COMMON_PLAYBACK_RATES } from '../../ui/playback-speed-menu/playback-speed-menu.component';
import { ReadAlongBarComponent } from './read-along-bar.component';
import { ReadAlongController } from './read-along-controller';

function createControllerStub() {
  return {
    active: signal(false),
    audioBookId: signal<string | null>('audio-1'),
    playing: signal(false),
    loading: signal(false),
    reconnecting: signal(false),
    loadError: signal<string | null>(null),
    currentTime: signal(120),
    duration: signal(600),
    rate: signal(1),
    notice: signal<string | null>(null),
    matching: signal(false),
    syncStatus: signal<{
      status: 'NotStarted' | 'Queued' | 'Processing' | 'Partial' | 'Ready' | 'Failed';
      stale: boolean;
      sttAvailable: boolean;
      completedChunks: number;
      totalChunks: number;
      cueCount: number;
      coverageRatio: number;
      etag: string | null;
      errorCode: string | null;
      errorMessage: string | null;
      updatedAtUtc: string | null;
      completedAtUtc: string | null;
    } | null>(null),
    syncPreparing: signal(false),
    syncInProgress: signal(false),
    syncProgressLabel: signal<string | null>(null),
    detached: signal(false),
    currentChapter: signal<string | null>('Chapter 1'),
    timeLabels: signal({ current: '2:00', total: '10:00' }),
    availableRates: COMMON_PLAYBACK_RATES,
    rateStep: 0.05,
    rateMin: 0.5,
    rateMax: 3,
    togglePlay: vi.fn(),
    skip: vi.fn(),
    seekTo: vi.fn(),
    setRate: vi.fn(),
    stop: vi.fn(),
    retryLoad: vi.fn(),
    dismissNotice: vi.fn(),
  };
}

describe('ReadAlongBarComponent', () => {
  let fixture: ComponentFixture<ReadAlongBarComponent>;
  let controller: ReturnType<typeof createControllerStub>;

  beforeEach(async () => {
    controller = createControllerStub();

    await TestBed.configureTestingModule({
      imports: [ReadAlongBarComponent],
      providers: [{ provide: ReadAlongController, useValue: controller }],
    }).compileComponents();

    fixture = TestBed.createComponent(ReadAlongBarComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((node) => node.remove());
  });

  it('renders nothing while inactive and shows transport controls when active', () => {
    expect(fixture.nativeElement.querySelector('[data-testid="read-along-bar"]')).toBeNull();

    controller.active.set(true);
    fixture.detectChanges();

    const bar = fixture.nativeElement.querySelector('[data-testid="read-along-bar"]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain('2:00 / 10:00');
    expect(bar.textContent).toContain('Chapter 1');
  });

  it('wires play/pause, skip, scrub, and stop actions to the controller', () => {
    controller.active.set(true);
    fixture.detectChanges();

    (fixture.nativeElement.querySelector('[data-testid="read-along-toggle"]') as HTMLButtonElement).click();
    expect(controller.togglePlay).toHaveBeenCalledTimes(1);

    (fixture.nativeElement.querySelector('[data-testid="read-along-back"]') as HTMLButtonElement).click();
    expect(controller.skip).toHaveBeenCalledWith(-15);

    (fixture.nativeElement.querySelector('[data-testid="read-along-forward"]') as HTMLButtonElement).click();
    expect(controller.skip).toHaveBeenCalledWith(15);

    const scrubber = fixture.nativeElement.querySelector('[data-testid="read-along-scrubber"]') as HTMLInputElement;
    scrubber.value = '300';
    scrubber.dispatchEvent(new Event('input'));
    expect(controller.seekTo).toHaveBeenCalledWith(300);

    (fixture.nativeElement.querySelector('[data-testid="read-along-stop"]') as HTMLButtonElement).click();
    expect(controller.stop).toHaveBeenCalledTimes(1);
  });

  it('hides and marks inert when resting with immersive chrome', () => {
    controller.active.set(true);
    fixture.componentRef.setInput('resting', true);
    fixture.detectChanges();

    const bar = fixture.nativeElement.querySelector('[data-testid="read-along-bar"]') as HTMLElement;
    expect(bar.classList.contains('is-resting')).toBe(true);
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    expect(bar.hasAttribute('inert')).toBe(true);
  });

  it('opens the companion menu and emits match, sync-text, and handoff actions', () => {
    controller.active.set(true);
    fixture.componentRef.setInput('canSyncText', true);
    fixture.componentRef.setInput('editions', [
      { id: 'audio-1', type: 'audiobook', hasFile: true, progressPercent: 0, narrator: 'Narrator A' },
      { id: 'audio-2', type: 'audiobook', hasFile: true, progressPercent: 0, narrator: 'Narrator B' },
    ]);
    fixture.detectChanges();

    const matchPageSpy = vi.fn();
    const matchAudioSpy = vi.fn();
    const prepareSyncSpy = vi.fn();
    const openFullSpy = vi.fn();
    const editionSpy = vi.fn();
    fixture.componentInstance.matchPageToAudio.subscribe(matchPageSpy);
    fixture.componentInstance.matchAudioToPage.subscribe(matchAudioSpy);
    fixture.componentInstance.prepareSync.subscribe(prepareSyncSpy);
    fixture.componentInstance.openInAudioReader.subscribe(openFullSpy);
    fixture.componentInstance.editionSelected.subscribe(editionSpy);

    const optionsBtn = fixture.nativeElement.querySelector('[data-testid="read-along-options"]') as HTMLButtonElement;
    optionsBtn.click();
    fixture.detectChanges();

    const syncBtn = document.querySelector('[data-testid="read-along-sync-text"]') as HTMLButtonElement;
    expect(syncBtn).not.toBeNull();
    expect(syncBtn.textContent).toContain('Sync text');
    syncBtn.click();
    expect(prepareSyncSpy).toHaveBeenCalledTimes(1);

    optionsBtn.click();
    fixture.detectChanges();
    const matchPageBtn = document.querySelector('[data-testid="read-along-match-page"]') as HTMLButtonElement;
    expect(matchPageBtn).not.toBeNull();
    matchPageBtn.click();
    expect(matchPageSpy).toHaveBeenCalledTimes(1);

    optionsBtn.click();
    fixture.detectChanges();
    (document.querySelector('[data-testid="read-along-open-full"]') as HTMLButtonElement).click();
    expect(openFullSpy).toHaveBeenCalledTimes(1);
  });

  it('shows Return to audio and Play from here pill while detached and emits both actions', () => {
    controller.active.set(true);
    controller.detached.set(true);
    fixture.detectChanges();

    const returnSpy = vi.fn();
    const playFromHereSpy = vi.fn();
    fixture.componentInstance.returnToAudio.subscribe(returnSpy);
    fixture.componentInstance.playFromHere.subscribe(playFromHereSpy);

    const pill = fixture.nativeElement.querySelector('[data-testid="read-along-detached"]') as HTMLElement;
    expect(pill).not.toBeNull();

    (fixture.nativeElement.querySelector('[data-testid="read-along-return-to-audio"]') as HTMLButtonElement).click();
    expect(returnSpy).toHaveBeenCalledTimes(1);

    (fixture.nativeElement.querySelector('[data-testid="read-along-play-from-here"]') as HTMLButtonElement).click();
    expect(playFromHereSpy).toHaveBeenCalledTimes(1);
  });

  it('shows the load error banner with a working Try again button', () => {
    controller.active.set(true);
    controller.loadError.set('Could not load the audiobook.');
    fixture.detectChanges();

    const errorBanner = fixture.nativeElement.querySelector('[data-testid="read-along-error"]') as HTMLElement;
    expect(errorBanner?.textContent).toContain('Could not load the audiobook.');

    (fixture.nativeElement.querySelector('[data-testid="read-along-retry"]') as HTMLButtonElement).click();
    expect(controller.retryLoad).toHaveBeenCalledTimes(1);
  });
});
