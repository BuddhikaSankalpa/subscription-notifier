export class RequestError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

export async function bounded<T>(
  work: Promise<T>,
  failure: string,
  ms = 10000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new RequestError(failure)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function api<T = Record<string, unknown>>(
  action: string,
  method = "GET",
  data?: unknown,
  account?: string,
  signal?: AbortSignal,
): Promise<T> {
  const push = action === "device" || action === "test";
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  async function request() {
    const res = await fetch("/api/" + action, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        ...(data === undefined ? {} : { "Content-Type": "application/json" }),
        ...(typeof window === "undefined"
          ? {}
          : {
              "X-Account":
                account ||
                new URLSearchParams(window.location.search).get("dashboard") ||
                "",
            }),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (controller.signal.aborted) throw new RequestError("Request cancelled.");
    if (
      res.type === "opaqueredirect" ||
      res.redirected ||
      (res.status >= 300 && res.status < 400) ||
      (res.status === 401 && action !== "login")
    ) {
      if (action !== "login" && typeof window !== "undefined") {
        window.dispatchEvent(new Event("private-details-clear"));
        location.replace("/?expired=1");
      }
      throw new RequestError(
        "Session expired or redirected. Sign in again.",
        401,
      );
    }
    const invalid = new RequestError(
      `Unexpected server response (HTTP ${res.status}). Reload and sign in again.`,
      res.status,
    );
    if (!res.headers.get("content-type")?.includes("application/json"))
      throw invalid;
    const result = await res.json().catch(() => {
      throw invalid;
    });
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw invalid;
    if (!res.ok) {
      // Only show known messages for push requests, never proxy/provider text.
      const errors: Record<string, string> = {
        "400":
          "Invalid device subscription. Disable and enable notifications again.",
        "403": "Origin mismatch. Check APP_ORIGIN.",
        "404": "Tap Enable notifications to link this device to your account.",
        "409":
          "Device is already linked. Switch accounts on this device first.",
        "410":
          "Device subscription expired. Disable and enable notifications again.",
        "422":
          "Push service rejected this subscription. Disable and enable notifications again.",
        "502": "Push service unavailable. Try again later.",
        "503": "Could not access device records. Try again later.",
        "500":
          result.code === "missing_subject"
            ? "Set VAPID_SUBJECT on the server to a mailto: or HTTPS contact."
            : "Check the server VAPID key pair and VAPID_SUBJECT.",
      };
      const reason = push ? errors[res.status] : result.error;
      throw new RequestError(
        reason || `Request failed (HTTP ${res.status}).`,
        res.status,
      );
    }
    if (
      (action === "test" && result.ok !== true) ||
      (action === "device" &&
        (method === "POST"
          ? typeof result.deviceId !== "string" ||
            !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(result.deviceId)
          : result.ok !== true))
    )
      throw invalid;
    return result as T;
  }
  try {
    return await bounded(
      request(),
      "Request timed out. Check your connection and try again.",
      15000,
    );
  } catch (e) {
    if (e instanceof RequestError) throw e;
    throw new RequestError(
      "Network request failed. Check your connection and try again.",
    );
  } finally {
    signal?.removeEventListener("abort", abort);
    controller.abort();
  }
}
export const message = (e: unknown) =>
  e instanceof Error ? e.message : "Request failed. Please retry.";
