export function getEventVisibility(createdAt: Date, now: Date, hidden: boolean) {
  const createdTime = createdAt.getTime();
  const currentTime = now.getTime();
  if (!Number.isFinite(createdTime) || !Number.isFinite(currentTime)) {
    throw new RangeError('Event visibility requires valid timestamps');
  }

  const age = currentTime - createdTime;
  const hour = 3_600_000;
  const publicEvent = !hidden && age >= 0;

  return {
    heatmap: publicEvent && age <= 72 * hour,
    listed: publicEvent && age <= 144 * hour,
    purge: age >= 14 * 24 * hour,
  };
}
