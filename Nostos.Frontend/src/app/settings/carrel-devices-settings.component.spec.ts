import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';

import type { CarrelDevice, CarrelPairingApproved, CarrelPendingPairing } from '../core/dtos/carrel.dtos';
import { CarrelService } from '../core/services/carrel.service';
import { ToastService } from '../core/services/toast.service';
import { CarrelDevicesSettingsComponent } from './carrel-devices-settings.component';

describe('CarrelDevicesSettingsComponent', () => {
  let fixture: ComponentFixture<CarrelDevicesSettingsComponent>;
  let component: CarrelDevicesSettingsComponent;
  let devices: CarrelDevice[];

  const pendingRuelle: CarrelPendingPairing = {
    code: 'K7Q-4MZ',
    deviceName: 'Kobo Clara BW',
    expiresAt: '2026-12-07T14:30:00Z',
    companion: 'ruelle',
  };

  const api = {
    devices: vi.fn(() => of({ devices })),
    revoke: vi.fn(() => of(undefined as void)),
    findPending: vi.fn(() => of(pendingRuelle)),
    approve: vi.fn(() =>
      of({
        deviceId: 'd3',
        deviceName: 'Kobo Clara BW',
        companion: 'ruelle',
      } as CarrelPairingApproved),
    ),
    deny: vi.fn(() => of(undefined as void)),
  };
  const toast = { success: vi.fn(), error: vi.fn() };

  const el = (testId: string) =>
    fixture.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  const all = (testId: string) =>
    Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${testId}"]`)) as HTMLElement[];
  const text = (testId: string) => el(testId)?.textContent?.replace(/\s+/g, ' ').trim();
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    devices = [
      {
        id: 'd1',
        name: 'X250',
        createdAt: '2026-11-01T09:00:00Z',
        lastUsedAt: '2026-11-12T08:30:00Z',
        companion: 'carrel',
      },
      {
        id: 'd2',
        name: 'Librem 14',
        createdAt: '2026-11-05T09:00:00Z',
        lastUsedAt: null,
        companion: 'carrel',
      },
    ];

    await TestBed.configureTestingModule({
      imports: [CarrelDevicesSettingsComponent],
      providers: [
        { provide: CarrelService, useValue: api },
        { provide: ToastService, useValue: toast },
        provideRouter([]),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CarrelDevicesSettingsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await settle();
  });

  afterEach(() => fixture.destroy());

  it('lists the paired devices and when each last synced', () => {
    const items = all('carrel-devices-item');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('X250');
    expect(items[0].textContent).toContain('Carrel');
    expect(items[0].textContent).toContain('last synced');
    expect(items[1].textContent).toContain('Librem 14');
    expect(items[1].textContent).toContain('not synced yet');
    expect(el('carrel-devices-pair')?.getAttribute('href')).toBe('/pair');
  });

  it('shows the server address and hides the localhost warning on Cloud', async () => {
    expect(text('companion-server-url')).toBeTruthy();

    component.serverUrl.set('http://localhost:4200');
    fixture.componentRef.setInput('isCloud', false);
    await settle();
    expect(el('companion-local-warning')).not.toBeNull();

    fixture.componentRef.setInput('isCloud', true);
    await settle();
    expect(el('companion-local-warning')).toBeNull();
  });

  it('pairs a Ruelle device inline and filters mixed companions', async () => {
    const input = el('companion-pair-code') as HTMLInputElement;
    input.value = 'k7q4mz';
    input.dispatchEvent(new Event('input'));
    await settle();

    expect(api.findPending).toHaveBeenCalledWith('K7Q-4MZ');
    expect(text('companion-pending-name')).toBe('Kobo Clara BW');
    expect(text('companion-pending-approval')).toContain('Ruelle');
    expect(text('companion-pending-approval')).toContain('reading progress');

    el('companion-inline-approve')!.click();
    await settle();

    expect(api.approve).toHaveBeenCalledWith('K7Q-4MZ');
    expect(toast.success).toHaveBeenCalledWith('Kobo Clara BW can sync with Nostos');
    expect(all('carrel-devices-item')).toHaveLength(3);
    expect(el('companion-filter')).not.toBeNull();

    component.companionFilter.set('ruelle');
    await settle();
    expect(all('carrel-devices-item')).toHaveLength(1);
    expect(all('carrel-devices-item')[0].textContent).toContain('Kobo Clara BW');
  });

  it('denies a waiting device inline', async () => {
    const input = el('companion-pair-code') as HTMLInputElement;
    input.value = 'k7q4mz';
    input.dispatchEvent(new Event('input'));
    await settle();

    el('companion-inline-deny')!.click();
    await settle();

    expect(api.deny).toHaveBeenCalledWith('K7Q-4MZ');
    expect(text('companion-pair-denied')).toContain('not paired');
    expect(toast.success).toHaveBeenCalledWith('Kobo Clara BW was not paired');
  });

  it('shows the official companions catalog and OPDS cross-link when enabled', async () => {
    expect(text('companion-catalog-carrel')).toContain('Carrel');
    expect(text('companion-catalog-carrel')).toContain('2 paired');
    expect(text('companion-catalog-ruelle')).toContain('Ruelle');
    expect(text('companion-catalog-ruelle')).toContain('Kobo e-reader');
    expect(el('companion-opds-crosslink')).toBeNull();

    const emitted: string[] = [];
    component.openSection.subscribe((s) => emitted.push(s));
    fixture.componentRef.setInput('supportsEreaderAccess', true);
    await settle();

    const link = el('companion-opds-crosslink')?.querySelector('button') as HTMLButtonElement;
    expect(link).not.toBeNull();
    link.click();
    expect(emitted).toEqual(['library']);
  });

  it('says so when no device is paired yet', async () => {
    devices = [];
    component.load();
    await settle();

    expect(text('carrel-devices-empty')).toContain('No devices paired yet');
  });

  it('asks before revoking, then removes the device', async () => {
    el('carrel-devices-revoke')!.click();
    await settle();
    expect(api.revoke).not.toHaveBeenCalled();
    expect(component.pendingRevoke()).toEqual(devices[0]);

    component.confirmRevoke();
    await settle();

    expect(api.revoke).toHaveBeenCalledWith('d1');
    expect(all('carrel-devices-item')).toHaveLength(1);
    expect(component.pendingRevoke()).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('X250 can no longer sync');
  });

  it('lets the person cancel the revoke', async () => {
    component.requestRevoke(devices[0]);
    component.cancelRevoke();
    await settle();

    expect(component.pendingRevoke()).toBeNull();
    expect(api.revoke).not.toHaveBeenCalled();
  });

  it('keeps a device whose revoke failed', async () => {
    api.revoke.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 })));
    component.requestRevoke(devices[0]);
    component.confirmRevoke();
    await settle();

    expect(all('carrel-devices-item')).toHaveLength(2);
    expect(toast.error).toHaveBeenCalledWith('Could not revoke X250');
  });

  it('treats an already revoked device as revoked', async () => {
    api.revoke.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
    component.requestRevoke(devices[0]);
    component.confirmRevoke();
    await settle();

    expect(all('carrel-devices-item')).toHaveLength(1);
    expect(toast.success).toHaveBeenCalledWith('X250 can no longer sync');
  });

  it('shows a paired phone with the Phone label, glyph and filter', async () => {
    devices = [
      ...devices,
      {
        id: 'd3',
        name: 'Pixel 10',
        createdAt: '2026-12-01T09:00:00Z',
        lastUsedAt: '2026-12-07T08:00:00Z',
        companion: 'mobile',
      },
    ];
    component.load();
    await settle();

    const phone = all('carrel-devices-item').find((item) => item.textContent?.includes('Pixel 10'));
    expect(phone?.textContent).toContain('Phone');
    const glyph = phone?.querySelector('app-companion-mark nostos-icon');
    expect(glyph?.getAttribute('aria-label')).toBe('Phone');
    expect(glyph?.querySelector('svg')).not.toBeNull();

    expect(el('companion-filter')).not.toBeNull();
    component.companionFilter.set('mobile');
    await settle();
    expect(all('carrel-devices-item')).toHaveLength(1);
    expect(all('carrel-devices-item')[0].textContent).toContain('Pixel 10');
  });

  it('pairs a phone inline and labels it Phone', async () => {
    api.findPending.mockReturnValueOnce(
      of({
        code: 'M7Q-4MZ',
        deviceName: 'Pixel 10',
        expiresAt: '2026-12-07T14:30:00Z',
        companion: 'mobile',
      }),
    );
    const input = el('companion-pair-code') as HTMLInputElement;
    input.value = 'm7q4mz';
    input.dispatchEvent(new Event('input'));
    await settle();

    expect(text('companion-pending-approval')).toContain('Phone');
    expect(text('companion-pending-approval')).toContain('reading progress');
    expect(
      el('companion-pending-approval')?.querySelector('app-companion-mark nostos-icon')?.getAttribute('aria-label'),
    ).toBe('Phone');
  });

  it('offers a retry when the list does not load', async () => {
    api.devices.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 })));
    component.load();
    await settle();

    expect(fixture.nativeElement.textContent).toContain('Could not load your devices');
    expect(component.loadFailed()).toBe(true);
  });
});
