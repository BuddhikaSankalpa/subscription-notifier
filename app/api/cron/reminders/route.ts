import { cronAuthorized } from "@/lib/auth";
import { database } from "@/lib/db";
import { scheduler } from "@/lib/scheduler";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(req: Request) {
  if (!cronAuthorized(req.headers.get("authorization")))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const result = await scheduler(await database());
    return Response.json(result, {
      status: result.failed || result.deferred ? 503 : 200,
      headers: { "Cache-Control": "no-store" },
    });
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
