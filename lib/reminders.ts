import { z } from "zod";

export const reminderConfig = z.object({
  reminderMode: z.enum(["days_before", "month_dates"]),
  reminderValues: z.array(z.number().int().min(1).max(31)).min(1).max(31),
}).superRefine((s, ctx) => {
  if (new Set(s.reminderValues).size !== s.reminderValues.length)
    ctx.addIssue({ code: "custom", path: ["reminderValues"], message: "Remove duplicate reminder values." });
  if (s.reminderMode === "days_before" && s.reminderValues.some(v => v > 28))
    ctx.addIssue({ code: "custom", path: ["reminderValues"], message: "Days before renewal must be from 1 to 28." });
}).transform(s => ({ ...s, reminderValues: [...s.reminderValues].sort((a, b) => a - b) }));

export type ReminderConfig = z.infer<typeof reminderConfig>;
export type StoredConfig = Partial<ReminderConfig> & { reminderDaysBefore?: number };
// Never fall back from an invalid new configuration.
export function readReminders(s: StoredConfig | Record<string, unknown>): ReminderConfig {
  return reminderConfig.parse(s.reminderMode === undefined && s.reminderValues === undefined
    ? { reminderMode: "days_before", reminderValues: [s.reminderDaysBefore] }
    : { reminderMode: s.reminderMode, reminderValues: s.reminderValues });
}
export function reminderLabel(s: ReminderConfig) {
  return s.reminderMode === "month_dates"
    ? "Monthly alerts: " + s.reminderValues.join(", ")
    : [...s.reminderValues].sort((a, b) => b - a).join(", ") +
      (s.reminderValues.length === 1 && s.reminderValues[0] === 1 ? " day" : " days") + " before renewal";
}
