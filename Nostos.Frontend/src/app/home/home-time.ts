/** The local part of the day named by the Home heading. */
export type DayPart = 'night' | 'morning' | 'afternoon' | 'evening';

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Before 5 Night, before 12 Morning, before 18 Afternoon, else Evening. */
export function dayPartOf(date: Date): DayPart {
  const hour = date.getHours();
  if (hour < 5) return 'night';
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

/** The local weekday name, capitalised: "Tuesday". */
export function weekdayOf(date: Date): string {
  return WEEKDAYS[date.getDay()];
}

/** The Home heading: "Tuesday evening". */
export function greetingFor(date: Date): string {
  return `${weekdayOf(date)} ${dayPartOf(date)}`;
}

/** The local calendar day, as `yyyy-MM-dd`. */
export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** The ISO instant of the start of the current local month. */
export function startOfLocalMonthIso(date: Date): string {
  return new Date(date.getFullYear(), date.getMonth(), 1, 0, 0, 0, 0).toISOString();
}

/**
 * Changes exactly when the heading would change: a new local day or a new
 * day part. Used to decide whether returning to the tab needs a refresh.
 */
export function greetingRefreshKey(date: Date): string {
  return `${localDayKey(date)}|${dayPartOf(date)}`;
}

/** The month a highlight was kept, with the year when it is not this year. */
export function keptInMonthLabel(createdAt: string | Date, now: Date): string {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '';
  const month = MONTHS[date.getMonth()];
  return date.getFullYear() === now.getFullYear()
    ? month
    : `${month} ${date.getFullYear()}`;
}

/** "You kept this in October", or "You kept this in October 2025". */
export function keptInHeading(createdAt: string | Date, now: Date): string {
  const label = keptInMonthLabel(createdAt, now);
  return label ? `You kept this in ${label}` : 'You kept this';
}
