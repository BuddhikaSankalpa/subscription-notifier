"use client";
import { useEffect, useRef, useState } from "react";
import { api, message } from "./client";
import Settings from "./settings";
import { changed } from "./fields";
import Notifications from "./notifications";
type Fields = {
  name: string;
  renewalDay: number;
  reminderDaysBefore: number;
  enabled: boolean;
};
type Item = Fields & {
  _id: string;
  next: { renewal: string; days: number };
  nextReminder: string;
  due: { renewal: string }[];
};
type Data = {
  today: string;
  items: Item[];
  name: string;
  history: {
    _id: string;
    name: string;
    renewal: string;
    status: string;
    updatedAt: string;
  }[];
};
const date = (s: string) =>
  new Intl.DateTimeFormat("en-GB", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(s + "T00:00:00Z"));
const defaults: Fields = {
  name: "",
  renewalDay: 1,
  reminderDaysBefore: 2,
  enabled: true,
};
export default function Dashboard({ accountId }: { accountId: string }) {
  const [settings, setSettings] = useState(false);
  const [data, setData] = useState<Data>(),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false),
    [draft, setDraft] = useState<Fields>(defaults),
    [editing, setEditing] = useState<Item | null>(null),
    [remove, setRemove] = useState<Item | null>(null),
    [diagnostic, setDiagnostic] = useState("");
  const dialog = useRef<HTMLDialogElement>(null),
    del = useRef<HTMLDialogElement>(null);
  const refresh = async () => setData(await api<Data>("dashboard"));
  useEffect(() => {
    refresh().catch((e) => setErr(message(e)));
  }, []);
  async function act(fn: () => Promise<void>) {
    setErr("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy(false);
    }
  }
  function editor(s: Item | null) {
    setErr("");
    setEditing(s);
    setDraft(
      s
        ? {
            name: s.name,
            renewalDay: s.renewalDay,
            reminderDaysBefore: s.reminderDaysBefore,
            enabled: s.enabled,
          }
        : defaults,
    );
    dialog.current?.showModal();
  }
  if (settings && data)
    return (
      <Settings
        id={accountId}
        name={data.name}
        close={() => setSettings(false)}
        rename={(name) => setData({ ...data, name })}
      />
    );
  const next = data?.items[0];
  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <img src="/icon-192.png" alt="" />
          Subscription Alert
        </div>
        <div className="actions">
          <strong>{data?.name}</strong>
          <button disabled={!data || busy} onClick={() => setSettings(true)}>
            Account settings
          </button>
          <button
            disabled={busy}
            onClick={() =>
              act(async () => {
                await api("logout", "POST");
                changed();
                location.replace("/");
              })
            }
          >
            Switch account / Log out
          </button>
        </div>
      </header>
      <section className="hero">
        <p className="eyebrow">
          {data ? date(data.today) : "Monthly calendar"} · Colombo
        </p>
        <h1>Renewal calendar</h1>
        <p>
          {next
            ? "Next up · " +
              next.name +
              " · " +
              (next.next.days === 0 ? "Renews today" : date(next.next.renewal))
            : "Your monthly renewals and reminders."}
        </p>
      </section>
      {err && (
        <div role="alert">
          {err}{" "}
          <button disabled={busy} onClick={() => act(refresh)}>
            Refresh dashboard
          </button>
        </div>
      )}
      <div className="layout">
        <section>
          <div className="section-head">
            <h2>Subscriptions{data ? " (" + data.items.length + ")" : ""}</h2>
            <button className="primary" onClick={() => editor(null)}>
              ＋ Add subscription
            </button>
          </div>
          <div className="stack">
            {!data && !err && <p role="status">Loading subscriptions…</p>}
            {data?.items.length === 0 && (
              <p className="card">
                No subscriptions yet. Add one to track its next renewal.
              </p>
            )}
            {data?.items.map((s) => (
              <article className="card" key={s._id}>
                <div className="row">
                  <div>
                    <p className="eyebrow">Monthly · Day {s.renewalDay}</p>
                    <h3>{s.name}</h3>
                  </div>
                  <span className="badge">
                    {s.enabled ? "Reminders on" : "Paused"}
                  </span>
                </div>
                <dl className="details">
                  <div>
                    <dt>Next renewal</dt>
                    <dd>{date(s.next.renewal)}</dd>
                  </div>
                  <div>
                    <dt>Time to renewal</dt>
                    <dd>
                      {s.next.days === 0 ? "Today" : s.next.days + " days"}
                    </dd>
                  </div>
                  <div>
                    <dt>Next scheduled reminder</dt>
                    <dd>{s.enabled ? date(s.nextReminder) : "Paused"}</dd>
                  </div>
                </dl>
                <div className="actions">
                  <button onClick={() => editor(s)}>Edit</button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        await api("subscriptions", "PUT", {
                          id: s._id,
                          data: {
                            name: s.name,
                            renewalDay: s.renewalDay,
                            reminderDaysBefore: s.reminderDaysBefore,
                            enabled: !s.enabled,
                          },
                        });
                        await refresh();
                      })
                    }
                  >
                    {s.enabled ? "Pause" : "Resume"}
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      setErr("");
                      setRemove(s);
                      del.current?.showModal();
                    }}
                  >
                    Delete
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
        <aside className="stack">
          <Notifications />
          <section className="panel">
            <p className="eyebrow">Asia/Colombo</p>
            <h2>Daily schedule</h2>
            <p>Around 9 am each day</p>
            <p className="muted">Preview today’s reminders for your account.</p>
            <button
              disabled={busy}
              onClick={() =>
                act(async () => {
                  const r = await api<{
                    due: { name: string; devices: number }[];
                  }>("diagnostic");
                  setDiagnostic(
                    r.due.length
                      ? r.due
                          .map(
                            (x) =>
                              x.name +
                              " · " +
                              x.devices +
                              " eligible device(s)",
                          )
                          .join(", ")
                      : "No reminders due today.",
                  );
                })
              }
            >
              Preview due reminders
            </button>
            <p aria-live="polite">{diagnostic}</p>
          </section>
          <section className="panel">
            <h2>Recent reminders</h2>
            {!data ? (
              <p>Loading history…</p>
            ) : data.history.length ? (
              data.history.map((h) => (
                <div key={h._id}>
                  <strong>{h.name}</strong>
                  <p>
                    {date(h.renewal)} ·{" "}
                    {h.status === "accepted"
                      ? "Push service accepted"
                      : h.status}
                  </p>
                </div>
              ))
            ) : (
              <p className="muted">
                Delivery history will appear after the scheduler sends a
                reminder.
              </p>
            )}
          </section>
        </aside>
      </div>
      <dialog ref={dialog} aria-labelledby="edit-title">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act(async () => {
              await api(
                "subscriptions",
                editing ? "PUT" : "POST",
                editing ? { id: editing._id, data: draft } : draft,
              );
              dialog.current?.close();
              await refresh();
            });
          }}
        >
          <h2 id="edit-title">{editing ? "Edit" : "Add"} subscription</h2>
          <label>
            Name
            <input
              required
              maxLength={80}
              autoFocus
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          {(["renewalDay", "reminderDaysBefore"] as const).map((k) => (
            <label key={k}>
              {k === "renewalDay"
                ? "Monthly renewal day (1–31)"
                : "Days before renewal (1–28)"}
              <input
                required
                type="number"
                min={1}
                max={k === "renewalDay" ? 31 : 28}
                value={draft[k] || ""}
                onChange={(e) =>
                  setDraft({ ...draft, [k]: Number(e.target.value) })
                }
              />
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) =>
                setDraft({ ...draft, enabled: e.target.checked })
              }
            />
            Reminders enabled
          </label>
          {err && <p role="alert">{err}</p>}
          <div className="actions">
            <button disabled={busy} type="submit">
              Save subscription
            </button>
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
          </div>
        </form>
      </dialog>
      <dialog ref={del} aria-labelledby="delete-title">
        <div className="stack">
          <h2 id="delete-title">Delete {remove?.name}?</h2>
          <p>This removes its renewal schedule.</p>
          {err && <p role="alert">{err}</p>}
          <div className="actions">
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await api("subscriptions", "DELETE", { id: remove?._id });
                  del.current?.close();
                  await refresh();
                })
              }
            >
              Confirm delete
            </button>
            <button onClick={() => del.current?.close()}>Cancel</button>
          </div>
        </div>
      </dialog>
    </main>
  );
}
