function mealTime(hour: number): string {
  if (hour >= 5 && hour < 11) return 'breakfast time';
  if (hour >= 11 && hour < 16) return 'lunch time';
  if (hour >= 16 && hour < 19) return 'snack time';
  if (hour >= 19 && hour < 23) return 'dinner time';
  return 'late night';
}

export function localTime(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { text: `${parts.weekday} ${parts.hour}:${parts.minute}`, meal: mealTime(Number(parts.hour)) };
}
