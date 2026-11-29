const hours = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  hour: 'numeric',
  hour12: false,
});

export function getBeijingHour(now: Date = new Date()): number {
  return Number(hours.format(now)) % 24;
}

export function getBeijingLightingMode(now: Date = new Date()): 'day' | 'night' {
  const hour = getBeijingHour(now);
  return hour >= 6 && hour < 18 ? 'day' : 'night';
}
