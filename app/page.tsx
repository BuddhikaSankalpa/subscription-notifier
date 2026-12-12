"use client";
import { useEffect, useState } from "react";
import { api, bounded, message } from "./client";
import { Name, Password, changed, tabId } from "./fields";
import Dashboard from "./dashboard";
import { newPassword, passwordHelp } from "@/lib/password";
// Prove possession of a pre-migration push registration without prompting for permission.
async function existingPush() {
  try {
    if (!("serviceWorker" in navigator)) return;
    const registration = await bounded(
      navigator.serviceWorker.getRegistration("/"),
      "Unavailable",
      2000,
    );
    if (!registration?.pushManager) return;
    const sub = await bounded(
      registration.pushManager.getSubscription(),
      "Unavailable",
      2000,
    );
    if (sub) return { endpoint: sub.endpoint, keys: sub.toJSON().keys };
  } catch {
    /* Login still works when push is unavailable. */
  }
}
type Account = { id: string; name: string };
export default function Home() {
  const [list, setList] = useState<Account[]>(),
    [selected, select] = useState<Account>(),
    [create, setCreate] = useState(false),
    [mine, setMine] = useState(""),
    [privatePage, open] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    let live = true;
    async function start() {
      const { accounts } = await api<{ accounts: Account[] }>("accounts");
      const { id } = await api<{ id: string | null }>("session");
      if (!live) return;
      setList(accounts);
      setMine(id ?? "");
      if (q.has("dashboard") && id && id === q.get("dashboard")) open(true);
      else if (q.has("dashboard") || q.has("expired"))
        setNotice("Session expired or account changed. Sign in again.");
      if (q.has("changed")) {
        select(accounts.find((a) => a.id === q.get("changed")));
        setNotice("Password changed. Sign in with your new password.");
      }
    }
    start().catch((e) => {
      if (live) setError(message(e));
    });
    const reload = () => {
      window.dispatchEvent(new Event("private-details-clear"));
      open(false); setMine("");
      location.replace("/");
    };
    const show = (e: PageTransitionEvent) => {
      if (e.persisted) reload();
    };
    const channel =
      "BroadcastChannel" in window
        ? new BroadcastChannel("account-change")
        : null;
    if (channel)
      channel.onmessage = (e) => {
        if (e.data !== tabId) reload();
      };
    const verify = async () => {
      if (document.visibilityState !== "visible" || !q.has("dashboard")) return;
      try {
        const session = await api<{ id: string | null }>("session");
        if (live && session.id !== q.get("dashboard")) {
          window.dispatchEvent(new Event("private-details-clear"));
          open(false); setMine("");
          location.replace("/?expired=1");
        }
      } catch {
        if (live) reload();
      }
    };
    document.addEventListener("visibilitychange", verify);
    window.addEventListener("pageshow", show);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", verify);
      channel?.close();
      window.removeEventListener("pageshow", show);
    };
  }, []);
  if (privatePage) return <Dashboard key={mine} accountId={mine} />;
  async function go(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const form = create || selected;
  return (
    <main className="login-shell">
      <section className="login-card chooser">
        <header className="hero">
          <div className="brand">
            <img src="/icon-192.png" alt="" /> Subscription Alert
          </div>
          <h1>
            {create
              ? "Create account"
              : selected
                ? selected.name
                : "Choose an account"}
          </h1>
          <p>
            {create
              ? "Your name will be visible on the account list."
              : selected
                ? "Enter your password to open your calendar."
                : "Keep your monthly renewals in one place."}
          </p>
        </header>
        {notice && <p role="status">{notice}</p>}
        {notice === "Password changed. Sign in with your new password." && (
          <p>After signing in, re-enable notifications on this device in the Notifications panel.</p>
        )}
        {error && <p role="alert">{error}</p>}
        {!list ? (
          error ? (
            <button onClick={() => location.reload()}>Try again</button>
          ) : (
            <p role="status">Loading accounts…</p>
          )
        ) : form ? (
          <form
            key={selected?.id ?? "new"}
            onSubmit={(e) => {
              e.preventDefault();
              const values = new FormData(e.currentTarget);
              void go(async () => {
                const password = values.get("password");
                if (create) {
                  const parsed = newPassword.safeParse(password);
                  if (!parsed.success) throw Error(parsed.error.issues[0].message);
                  const { id } = await api<{ id: string }>("register", "POST", {
                    name: values.get("name"),
                    password,
                  });
                  const { accounts } = await api<{ accounts: Account[] }>(
                    "accounts",
                  );
                  setList(accounts);
                  select(accounts.find((a) => a.id === id));
                  setCreate(false);
                  setNotice("Account created. Sign in to get started.");
                } else if (selected) {
                  await api("login", "POST", {
                    id: selected.id,
                    password,
                    existingPush: await existingPush(),
                  });
                  changed();
                  location.replace("/?dashboard=" + selected.id);
                }
              });
            }}
          >
            {create && <Name />}
            <Password fresh={create} />
            {create && (
              <small>
                {passwordHelp} Save your password somewhere safe. Email
                recovery is unavailable.
              </small>
            )}
            <button disabled={busy} type="submit">
              {busy
                ? "Please wait…"
                : create
                  ? "Create account"
                  : "Unlock dashboard"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                select(undefined);
                setCreate(false);
                setError("");
                setNotice("");
              }}
            >
              Back to accounts
            </button>
          </form>
        ) : (
          <>
            {mine && (
              <div className="stack">
                <a className="button primary" href={"/?dashboard=" + mine}>
                  Open my dashboard
                </a>
                <button
                  disabled={busy}
                  onClick={() =>
                    void go(async () => {
                      await api("logout", "POST", undefined, mine);
                      changed();
                      location.replace("/");
                    })
                  }
                >
                  Switch account / Log out
                </button>
                <small>
                  Switching stops notifications for this account on this device.
                </small>
              </div>
            )}
            <div className="accounts">
              {list.map((a) => (
                <button
                  key={a.id}
                  disabled={!!mine}
                  onClick={() => {
                    select(a);
                    setError("");
                    setNotice("");
                  }}
                >
                  <span aria-hidden="true">
                    {Array.from(a.name)[0]?.toUpperCase()}
                  </span>
                  <strong>{a.name}</strong>
                  <svg
                    viewBox="0 0 24 24"
                    width="21"
                    height="21"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    aria-label="Locked"
                    role="img"
                  >
                    <rect x="5" y="10" width="14" height="11" rx="3" />
                    <path d="M8 10V7a4 4 0 018 0v3M12 14v3" />
                  </svg>
                </button>
              ))}
            </div>
            <button
              className="primary"
              disabled={!!mine || list.length >= 5}
              onClick={() => {
                setCreate(true);
                setError("");
                setNotice("");
              }}
            >
              ＋ Create account
            </button>
            {list.length >= 5 && <small>All five accounts are in use.</small>}
          </>
        )}
      </section>
    </main>
  );
}
