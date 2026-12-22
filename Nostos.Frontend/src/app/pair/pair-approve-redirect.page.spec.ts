import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { vi } from 'vitest';

import { PairApproveRedirectPage } from './pair-approve-redirect.page';

describe('PairApproveRedirectPage', () => {
  let fixture: ComponentFixture<PairApproveRedirectPage>;
  let navigate: ReturnType<typeof vi.fn>;

  async function open(query: Record<string, string>): Promise<void> {
    navigate = vi.fn();
    await TestBed.configureTestingModule({
      imports: [PairApproveRedirectPage],
      providers: [
        { provide: Router, useValue: { navigate } },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(query) } },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PairApproveRedirectPage);
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it('keeps the code and return=app when handing over to /pair', async () => {
    await open({ code: 'K7Q-4MZ', return: 'app' });

    expect(navigate).toHaveBeenCalledWith(['/pair'], {
      queryParams: { code: 'K7Q-4MZ', return: 'app' },
      replaceUrl: true,
    });
  });

  it('keeps the code alone when return is missing or another value', async () => {
    await open({ code: 'K7Q-4MZ', return: 'https://evil.example' });

    expect(navigate).toHaveBeenCalledWith(['/pair'], {
      queryParams: { code: 'K7Q-4MZ' },
      replaceUrl: true,
    });
  });
});
