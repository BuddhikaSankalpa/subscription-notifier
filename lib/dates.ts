export const zone = "Asia/Colombo";
const dayMs = 86400000;
export const localDate = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
export type Schedule = {
  renewalDay: number;
  reminderDaysBefore: number;
  enabled: boolean;
};
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export function schedule(s: Schedule, today = localDate()) {
  const [year, month] = today.split("-").map(Number);
  const start = Date.parse(today + "T00:00:00Z");
  const occurrences = [-1, 0, 1, 2].map((offset) => {
    const last = new Date(Date.UTC(year, month + offset, 0)).getUTCDate();
    const time = Date.UTC(
      year,
      month - 1 + offset,
      Math.min(s.renewalDay, last),
    );
    return {
      renewal: iso(time),
      reminder: iso(time - s.reminderDaysBefore * dayMs),
      days: (time - start) / dayMs,
    };
  });
  const next = occurrences.find((o) => o.days >= 0)!;
  // Catch up strictly before renewal, including subscriptions created late.
  const due = s.enabled
    ? occurrences.filter((o) => o.days > 0 && o.reminder <= today)
    : [];
  const nextReminder = occurrences.find((o) => o.reminder >= today)!.reminder;
  return { next, due, nextReminder };
}
