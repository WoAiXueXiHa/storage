import { describe, expect, it } from 'vitest';
import { getBeijingHour, getBeijingLightingMode } from '../beijingLighting';
describe('北京时间昼夜', () => {
  it.each([
    ['05:59', 'night'],
    ['06:00', 'day'],
    ['17:59', 'day'],
    ['18:00', 'night'],
    ['00:00', 'night'],
  ] as const)('%s → %s', (time, mode) => {
    const now = new Date('2026-06-01T' + time + ':00+08:00');
    expect(getBeijingHour(now)).toBe(Number(time.slice(0, 2)));
    expect(getBeijingLightingMode(now)).toBe(mode);
  });
});
