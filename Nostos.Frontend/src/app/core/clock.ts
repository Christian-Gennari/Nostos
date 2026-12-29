import { InjectionToken } from '@angular/core';

/** The current local time, injectable so screens can be tested across the day. */
export type Clock = () => Date;

export const CLOCK = new InjectionToken<Clock>('NostosClock', {
  providedIn: 'root',
  factory: () => () => new Date(),
});
