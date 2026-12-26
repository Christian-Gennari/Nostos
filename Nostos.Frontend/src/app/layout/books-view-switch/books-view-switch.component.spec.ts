import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { BooksViewSwitchComponent, type BooksView } from './books-view-switch.component';

@Component({
  standalone: true,
  imports: [BooksViewSwitchComponent],
  template: `<app-books-view-switch [active]="active()" />`,
})
class SwitchHost {
  readonly active = signal<BooksView>('home');
}

describe('BooksViewSwitchComponent', () => {
  let fixture: ComponentFixture<SwitchHost>;
  let host: SwitchHost;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SwitchHost],
      providers: [provideRouter([])],
    }).compileComponents();
    fixture = TestBed.createComponent(SwitchHost);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  const links = (): HTMLAnchorElement[] =>
    Array.from(fixture.nativeElement.querySelectorAll('nav a'));

  it('renders a labelled navigation landmark with Home and Library links', () => {
    const nav = fixture.nativeElement.querySelector('nav') as HTMLElement;
    expect(nav.getAttribute('aria-label')).toBe('Books views');
    expect(links().map((a) => ({ label: a.textContent?.trim(), href: a.getAttribute('href') }))).toEqual([
      { label: 'Home', href: '/home' },
      { label: 'Library', href: '/library' },
    ]);
  });

  it('marks the active route with aria-current="page"', () => {
    expect(links()[0].getAttribute('aria-current')).toBe('page');
    expect(links()[1].getAttribute('aria-current')).toBeNull();

    host.active.set('library');
    fixture.detectChanges();

    expect(links()[0].getAttribute('aria-current')).toBeNull();
    expect(links()[1].getAttribute('aria-current')).toBe('page');
  });
});
