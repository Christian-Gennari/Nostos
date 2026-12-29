import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ListenDialog } from './listen-dialog.component';

describe('ListenDialog', () => {
  let fixture: ComponentFixture<ListenDialog>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ListenDialog],
    }).compileComponents();

    fixture = TestBed.createComponent(ListenDialog);
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('bookTitle', 'Dracula');
    fixture.componentRef.setInput('audiobooks', [
      {
        id: 'audio-1',
        type: 'audiobook',
        hasFile: true,
        progressPercent: 25,
        narrator: 'Alan Cumming',
        duration: '15h 22m',
      },
    ]);
    fixture.componentRef.setInput('syncsText', true);
    fixture.componentRef.setInput('readAloudOffered', true);
    fixture.detectChanges();
  });

  it('renders the Listen heading and all three listening methods', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('#listen-dialog-title')?.textContent?.trim()).toBe('Listen');
    expect(el.querySelector('.listen-subtitle')?.textContent?.trim()).toBe('Dracula');

    const readAlong = el.querySelector('[data-testid="listen-dialog-audiobook"]') as HTMLButtonElement;
    expect(readAlong.textContent).toContain('Read along with audiobook');
    expect(readAlong.textContent).toContain('15h 22m • Alan Cumming');
    expect(readAlong.textContent).toContain('Plays alongside and marks the sentence it reads');

    const fullPlayer = el.querySelector('[data-testid="listen-dialog-full-player"]') as HTMLButtonElement;
    expect(fullPlayer.textContent).toContain('Open full audiobook player');
    expect(fullPlayer.textContent).toContain('Leave the text and listen in the full player');

    const readAloud = el.querySelector('[data-testid="listen-dialog-read-aloud"]') as HTMLButtonElement;
    expect(readAloud.textContent).toContain('Read aloud');
    expect(readAloud.textContent).toContain('A text-to-speech voice reads the page');
  });

  it('emits listenAlong, openFullAudioPlayer, and readAloud when rows are clicked', () => {
    const listenAlongSpy = vi.fn();
    const fullPlayerSpy = vi.fn();
    const readAloudSpy = vi.fn();
    fixture.componentInstance.listenAlong.subscribe(listenAlongSpy);
    fixture.componentInstance.openFullAudioPlayer.subscribe(fullPlayerSpy);
    fixture.componentInstance.readAloud.subscribe(readAloudSpy);

    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('[data-testid="listen-dialog-audiobook"]') as HTMLButtonElement).click();
    (el.querySelector('[data-testid="listen-dialog-full-player"]') as HTMLButtonElement).click();
    (el.querySelector('[data-testid="listen-dialog-read-aloud"]') as HTMLButtonElement).click();

    expect(listenAlongSpy).toHaveBeenCalledWith('audio-1');
    expect(fullPlayerSpy).toHaveBeenCalledTimes(1);
    expect(readAloudSpy).toHaveBeenCalledTimes(1);
  });
});
