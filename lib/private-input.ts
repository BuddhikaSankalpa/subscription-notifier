import { z } from "zod";

export const privateEntryLimit = 100;
export const privateBodyLimit = 64 * 1024;
export const privateContent = z.object({
  title: z.string().min(1).max(160).refine(v => v.trim().length > 0, "Enter a title."),
  username: z.string().max(320),
  password: z.string().max(2048),
  notes: z.string().max(8000),
}).strict().refine(v => v.username.trim().length > 0 || v.password.length > 0 || v.notes.trim().length > 0, {
  message: "Enter a username, password, or note.",
});
export type PrivateContent = z.infer<typeof privateContent>;
export type PrivateSummary = { id: string; title: string; username: string };
const recordId = z.string().regex(/^[a-f0-9]{24}$/);
export const privateRequest = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list"), search: z.string().max(320) }).strict(),
  z.object({ operation: z.literal("view"), id: recordId }).strict(),
  z.object({ operation: z.literal("create"), content: privateContent }).strict(),
  z.object({ operation: z.literal("edit"), id: recordId, content: privateContent }).strict(),
  z.object({ operation: z.literal("delete"), id: recordId }).strict(),
]);
