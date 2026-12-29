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
    followAndHighlight: signal(true),
    resumeAheadOffer: signal<{ seconds: number; label: string } | null>(null),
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
    toggleFollowAndHighlight: vi.fn(),
    resumeAhead: vi.fn(),
    dismissResumeAheadOffer: vi.fn(),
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
    expect(controller.seekTo).toHaveBeenCalledWith(300, { persist: false });
    scrubber.dispatchEvent(new Event('change'));
    expect(controller.seekTo).toHaveBeenCalledWith(300, { persist: true });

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

  it('shows only real playback context in the status line, never a sync chunk counter', () => {
    controller.active.set(true);
    controller.syncStatus.set({
      status: 'Processing',
      stale: false,
      sttAvailable: true,
      completedChunks: 2,
      totalChunks: 214,
      cueCount: 2,
      coverageRatio: 0.1,
      etag: null,
      errorCode: null,
      errorMessage: null,
      updatedAtUtc: null,
      completedAtUtc: null,
    });
    fixture.detectChanges();

    const status = fixture.nativeElement.querySelector('[data-testid="read-along-status"]') as HTMLElement;
    expect(status.textContent).toBe('Chapter 1');
    expect(status.textContent).not.toContain('Syncing');
    expect(status.textContent).not.toContain('214');

    controller.reconnecting.set(true);
    fixture.detectChanges();
    expect(status.textContent).toBe('Reconnecting audio…');

    controller.reconnecting.set(false);
    controller.matching.set(true);
    fixture.detectChanges();
    expect(status.textContent).toBe('Matching place…');
  });

  it('places Full audio player inside the options menu rather than crowding the bar', () => {
    controller.active.set(true);
    fixture.componentRef.setInput('canSyncText', false);
    fixture.detectChanges();

    // Not rendered directly on the bar; the options trigger stays available.
    expect(fixture.nativeElement.querySelector('[data-testid="read-along-open-full"]')).toBeNull();
    const optionsBtn = fixture.nativeElement.querySelector('[data-testid="read-along-options"]') as HTMLButtonElement;
    expect(optionsBtn).not.toBeNull();

    const openFullSpy = vi.fn();
    fixture.componentInstance.openInAudioReader.subscribe(openFullSpy);

    optionsBtn.click();
    fixture.detectChanges();

    const menu = document.querySelector('[data-testid="read-along-menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    const open = menu.querySelector('[data-testid="read-along-open-full"]') as HTMLButtonElement;
    expect(open).not.toBeNull();
    expect(open.textContent?.trim()).toBe('Full audio player');

    open.click();
    expect(openFullSpy).toHaveBeenCalledTimes(1);
  });

  it('opens the decluttered menu with follow & highlight, full audio player, and inline audio source choices', () => {
    controller.active.set(true);
    fixture.componentRef.setInput('canSyncText', true);
    fixture.componentRef.setInput('canSwitchToReadAloud', true);
    fixture.componentRef.setInput('editions', [
      { id: 'audio-1', type: 'audiobook', hasFile: true, progressPercent: 0, narrator: 'Narrator A' },
      { id: 'audio-2', type: 'audiobook', hasFile: true, progressPercent: 0, narrator: 'Narrator B' },
    ]);
    fixture.detectChanges();

    const switchTtsSpy = vi.fn();
    const editionSpy = vi.fn();
    fixture.componentInstance.switchToReadAloud.subscribe(switchTtsSpy);
    fixture.componentInstance.editionSelected.subscribe(editionSpy);

    const optionsBtn = fixture.nativeElement.querySelector('[data-testid="read-along-options"]') as HTMLButtonElement;
    optionsBtn.click();
    fixture.detectChanges();

    const menu = document.querySelector('[data-testid="read-along-menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.textContent).toContain('Follow & highlight text');
    expect(menu.textContent).toContain('Full audio player');
    expect(menu.textContent).toContain('Audio source');
    expect(menu.textContent).toContain('Read aloud (AI voice)');
    expect(menu.querySelector('[data-testid="read-along-sync-text"]')).toBeNull();
    expect(menu.querySelector('[data-testid="read-along-match-page"]')).toBeNull();
    expect(menu.querySelector('[data-testid="read-along-match-audio"]')).toBeNull();
    expect(menu.querySelector('[data-testid="read-along-open-full"]')).not.toBeNull();

    (menu.querySelector('[data-testid="read-along-follow-toggle"]') as HTMLButtonElement).click();
    expect(controller.toggleFollowAndHighlight).toHaveBeenCalledTimes(1);

    optionsBtn.click();
    fixture.detectChanges();
    const editionButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-testid="read-along-menu"] [role="menuitemradio"]'),
    );
    expect(editionButtons.map((b) => b.textContent?.trim())).toEqual([
      'Audiobook · Narrator A',
      'Audiobook · Narrator B',
      'Read aloud (AI voice)',
    ]);
  });

  it('emits the chosen edition and the switch to AI read-aloud from the audio source group', () => {
    controller.active.set(true);
    fixture.componentRef.setInput('editions', [
      { id: 'audio-1', type: 'audiobook', hasFile: true, progressPercent: 0 },
      { id: 'audio-2', type: 'audiobook', hasFile: true, progressPercent: 0 },
    ]);
    fixture.componentRef.setInput('canSwitchToReadAloud', true);
    fixture.detectChanges();
    const switchTtsSpy = vi.fn();
    const editionSpy = vi.fn();
    fixture.componentInstance.switchToReadAloud.subscribe(switchTtsSpy);
    fixture.componentInstance.editionSelected.subscribe(editionSpy);

    const optionsBtn = fixture.nativeElement.querySelector('[data-testid="read-along-options"]') as HTMLButtonElement;
    optionsBtn.click();
    fixture.detectChanges();
    (document.querySelector('[data-testid="read-along-edition-audio-2"]') as HTMLButtonElement).click();
    expect(editionSpy).toHaveBeenCalledWith('audio-2');

    optionsBtn.click();
    fixture.detectChanges();
    (document.querySelector('[data-testid="read-along-switch-tts"]') as HTMLButtonElement).click();
    expect(switchTtsSpy).toHaveBeenCalledTimes(1);
  });

  it('hides the options trigger only when there is nothing left in the menu', () => {
    controller.active.set(true);
    fixture.detectChanges();
    // Full audio player is offered by default, so the options trigger is shown.
    expect(fixture.nativeElement.querySelector('[data-testid="read-along-options"]')).not.toBeNull();

    fixture.componentRef.setInput('canOpenFullAudioPlayer', false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="read-along-options"]')).toBeNull();

    fixture.componentRef.setInput('canSwitchToReadAloud', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="read-along-options"]')).not.toBeNull();
  });

  it('renders the subtle resume-ahead pill with one-tap resume and dismiss', () => {
    controller.active.set(true);
    controller.resumeAheadOffer.set({ seconds: 800, label: '13:20' });
    fixture.detectChanges();

    const pill = fixture.nativeElement.querySelector('[data-testid="read-along-resume-ahead-pill"]') as HTMLElement;
    expect(pill).not.toBeNull();
    const resume = pill.querySelector('[data-testid="read-along-resume-ahead"]') as HTMLButtonElement;
    expect(resume.textContent).toContain('Resume at 13:20');
    resume.click();
    expect(controller.resumeAhead).toHaveBeenCalledTimes(1);

    (pill.querySelector('[data-testid="read-along-resume-ahead-dismiss"]') as HTMLButtonElement).click();
    expect(controller.dismissResumeAheadOffer).toHaveBeenCalledTimes(1);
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
