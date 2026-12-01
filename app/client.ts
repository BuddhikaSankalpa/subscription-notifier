export async function api<T = Record<string, unknown>>(
  action: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const res = await fetch("/api/" + action, {
    method,
    cache: "no-store",
    headers: data === undefined ? {} : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await res.json();
  if (!res.ok) {
    if (res.status === 401 && action !== "login") location.assign("/login");
    throw Object.assign(Error(result.error || "Request failed."), {
      status: res.status,
    });
  }
  return result;
}
export const message = (e: unknown) =>
  e instanceof Error ? e.message : "Request failed. Please retry.";
