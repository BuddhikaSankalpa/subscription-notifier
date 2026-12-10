import { z } from "zod";
import { reminderConfig } from "./reminders";
export const subscription = z
  .object({
    name: z.string().trim().min(1).max(80),
    renewalDay: z.number().int().min(1).max(31),
    reminderMode: z.enum(["days_before", "month_dates"]),
    reminderValues: z.array(z.number()),
    enabled: z.boolean().default(true),
  })
  .strict()
  .transform((s, ctx) => {
    const parsed = reminderConfig.safeParse(s);
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
      return z.NEVER;
    }
    return { ...s, ...parsed.data };
  });
export const id = z.string().regex(/^[a-f0-9]{24}$/);
const endpoint = z
  .url()
  .max(4096)
  .refine((raw) => {
    const u = new URL(raw);
    const hosts = [
      "web.push.apple.com",
      "push.apple.com",
      "fcm.googleapis.com",
      "updates.push.services.mozilla.com",
      "notify.windows.com",
      "push.services.mozilla.com",
    ];
    return (
      u.protocol === "https:" &&
      !u.port &&
      !u.username &&
      !u.password &&
      hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h))
    );
  }, "Unsupported push provider");
export const device = z.object({
  deviceId: z.uuid(),
  endpoint,
  keys: z.object({
    auth: z.string().regex(/^[\w-]{22}$/),
    p256dh: z.string().regex(/^[\w-]{87}$/),
  }),
});
export const deviceRef = z.object({ deviceId: z.uuid() }).strict();
