export function relativeAge(value: string) {
  const ageMinutes = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60_000));
  if (ageMinutes < 1) return 'Hace menos de 1 min';
  if (ageMinutes < 60) return `Hace ${ageMinutes} min`;
  const ageHours = Math.floor(ageMinutes / 60);
  if (ageHours < 24) return `Hace ${ageHours} h`;
  const ageDays = Math.floor(ageHours / 24);
  return `Hace ${ageDays} ${ageDays === 1 ? 'día' : 'días'}`;
}

