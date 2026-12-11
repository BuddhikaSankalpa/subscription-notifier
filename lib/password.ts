import { z } from "zod";

export const passwordMin = 5;
export const passwordMax = 256;
export const passwordHelp = `Use ${passwordMin}–${passwordMax} characters.`;
export const newPassword = z.string().min(passwordMin, passwordHelp).max(passwordMax, passwordHelp);
export const passwordChange = z.object({
  password: newPassword,
  confirm: newPassword,
}).strict().refine(value => value.password === value.confirm, {
  message: "New passwords do not match.",
  path: ["confirm"],
});
