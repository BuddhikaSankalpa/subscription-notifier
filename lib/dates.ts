import { readReminders, type StoredConfig } from "./reminders";

export const zone = "Asia/Colombo";
const dayMs = 86400000;
export const catchUpDays = 7;
export const localDate = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const time = (date: string) => Date.parse(date + "T00:00:00Z");
// UTC represents a Colombo calendar date; never use host-local date arithmetic.
export const addDays = (date: string, days: number) => iso(time(date) + days * dayMs);
export const activationDate = (now = new Date()) => addDays(localDate(now), 1);
export type Schedule = StoredConfig & {
  renewalDay: number;
  enabled: boolean;
  reminderActiveFrom?: string;
  createdAt?: Date;
  updatedAt?: Date;
};
export type Occurrence = { renewal: string; reminder: string; days: number };

export function schedule(s: Schedule, today = localDate()) {
  const config = readReminders(s);
  const [year, month] = today.split("-").map(Number);
  const start = time(today);
  const activeFrom = s.reminderActiveFrom ??
    (s.updatedAt || s.createdAt ? localDate(new Date(s.updatedAt ?? s.createdAt!)) : "0000-01-01");
  const calendar = (offset: number, day: number) => {
    const last = new Date(Date.UTC(year, month + offset, 0)).getUTCDate();
    return iso(Date.UTC(year, month - 1 + offset, Math.min(day, last)));
  };
  const renewals = Array.from({ length: 16 }, (_, i) => calendar(i - 1, s.renewalDay));
  const next = { renewal: renewals.find(r => r >= today)!, days: 0 };
  next.days = (time(next.renewal) - start) / dayMs;
  const byDate = new Map<string, Occurrence>();
  for (let offset = -1; offset <= 13; offset++) {
    const renewal = calendar(offset, s.renewalDay);
    for (const value of config.reminderValues) {
      const reminder = config.reminderMode === "days_before"
        ? addDays(renewal, -value) : calendar(offset, value);
      const relevant = config.reminderMode === "days_before" ? renewal
        : renewals.find(r => r >= reminder)!;
      if (!byDate.has(reminder)) byDate.set(reminder, {
        reminder, renewal: relevant, days: (time(relevant) - start) / dayMs,
      });
    }
  }
  const applicable = [...byDate.values()].sort((a, b) => a.reminder.localeCompare(b.reminder))
    .filter(o => o.reminder >= activeFrom);
  const due = s.enabled ? applicable.filter(o => o.reminder <= today &&
    o.reminder >= addDays(today, 1 - catchUpDays) &&
    (config.reminderMode === "month_dates" || o.renewal > today)) : [];
  const upcoming = applicable.filter(o => o.reminder >= today);
  return { next, due, nextReminder: upcoming[0]?.reminder, upcoming: upcoming.slice(0, 5) };
}
