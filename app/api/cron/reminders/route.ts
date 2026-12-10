import { cronAuthorized } from "@/lib/auth";
import { database, setup, setupId } from "@/lib/db";
import { scheduler, reminderSetupId } from "@/lib/scheduler";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(req: Request) {
  if (!cronAuthorized(req.headers.get("authorization")))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const db = await database();
    if (!(await setup(db).findOne({ _id: setupId })))
      return Response.json({ error: "Setup required." }, { status: 503 });
    if (!(await db.collection<{ _id: string }>("appState").findOne({ _id: reminderSetupId })))
      return Response.json({ error: "Reminder migration required." }, { status: 503 });
    const result = await scheduler(db);
    const { today, accepted, failed, deferred } = result;
    return Response.json(
      { today, accepted, failed, deferred },
      {
        status: result.failed || result.deferred ? 503 : 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch {
    return Response.json(
      {
        error:
          "Scheduler unavailable. Check Atlas connectivity and configuration.",
      },
      { status: 503 },
    );
  }
}
