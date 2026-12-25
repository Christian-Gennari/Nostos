import { describe, expect, it } from 'vitest';

import {
  dayPartOf,
  greetingFor,
  greetingRefreshKey,
  keptInHeading,
  keptInMonthLabel,
  localDayKey,
  startOfLocalMonthIso,
  weekdayOf,
} from './home-time';

describe('Home time text', () => {
  it('splits the day at 5, 12 and 18 local hours', () => {
    const at = (hour: number, minute = 0) => new Date(2026, 11, 22, hour, minute);
    expect(dayPartOf(at(0))).toBe('night');
    expect(dayPartOf(at(4, 59))).toBe('night');
    expect(dayPartOf(at(5))).toBe('morning');
    expect(dayPartOf(at(11, 59))).toBe('morning');
    expect(dayPartOf(at(12))).toBe('afternoon');
    expect(dayPartOf(at(17, 59))).toBe('afternoon');
    expect(dayPartOf(at(18))).toBe('evening');
    expect(dayPartOf(at(23, 59))).toBe('evening');
  });

  it('writes the local weekday and lower-case day part', () => {
    const date = new Date(2026, 11, 22, 19, 0); // Tuesday
    expect(weekdayOf(date)).toBe('Tuesday');
    expect(greetingFor(date)).toBe('Tuesday evening');
    expect(greetingFor(new Date(2026, 11, 22, 3, 0))).toBe('Tuesday night');
    expect(greetingFor(new Date(2026, 11, 22, 8, 0))).toBe('Tuesday morning');
    expect(greetingFor(new Date(2026, 11, 22, 14, 0))).toBe('Tuesday afternoon');
  });

  it('builds the local day key and the start of the local month as an ISO instant', () => {
    const date = new Date(2026, 9, 22, 18, 30);
    expect(localDayKey(date)).toBe('2026-10-22');
    expect(startOfLocalMonthIso(date)).toBe(new Date(2026, 9, 1, 0, 0, 0, 0).toISOString());
  });

  it('changes the refresh key on a new day part or a new day', () => {
    const morning = new Date(2026, 11, 22, 9, 0);
    const noon = new Date(2026, 11, 22, 12, 0);
    const nextDay = new Date(2026, 11, 23, 9, 0);
    expect(greetingRefreshKey(noon)).not.toBe(greetingRefreshKey(morning));
    expect(greetingRefreshKey(nextDay)).not.toBe(greetingRefreshKey(morning));
    expect(greetingRefreshKey(new Date(2026, 11, 22, 9, 59))).toBe(
      greetingRefreshKey(morning),
    );
  });

  it('names the kept month, adding the year only when it is not this year', () => {
    const now = new Date(2026, 11, 22, 19, 0);
    const october = new Date(2026, 9, 12, 10, 0);
    const lastYear = new Date(2025, 9, 12, 10, 0);
    expect(keptInMonthLabel(october, now)).toBe('October');
    expect(keptInMonthLabel(lastYear, now)).toBe('October 2025');
    expect(keptInHeading(october, now)).toBe('You kept this in October');
    expect(keptInHeading(lastYear, now)).toBe('You kept this in October 2025');
  });
});
