"use client";
import { useEffect, useRef, useState } from "react";
import { api, message } from "./client";
import Settings from "./settings";
import { changed } from "./fields";
import Notifications from "./notifications";
import AccountMenu from "./account-menu";
import PrivateDetails from "./private-details";
import { reminderLabel, type ReminderConfig } from "@/lib/reminders";
import { subscription } from "@/lib/input";
type Fields = ReminderConfig & {
  name: string;
  renewalDay: number;
  enabled: boolean;
};
type Item = Fields & {
  _id: string;
  next: { renewal: string; days: number };
  nextReminder?: string;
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
    scheduledDate?: string;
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
  reminderMode: "days_before",
  reminderValues: [2],
  enabled: true,
};
export default function Dashboard({ accountId }: { accountId: string }) {
  const [settings, setSettings] = useState(false);
  const [tab, setTab] = useState("subscriptions");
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
            reminderMode: s.reminderMode,
            reminderValues: [...s.reminderValues],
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
      <header className="topbar dashboard-header">
        <div className="brand">
          <img src="/icon-192.png" alt="" />
          <span>Subscription Alert</span>
        </div>
        <AccountMenu
          name={data?.name}
          busy={busy}
          onSettings={() => setSettings(true)}
          onLogout={() => void act(async () => {
            window.dispatchEvent(new Event("private-details-clear"));
            setTab("subscriptions");
            await api("logout", "POST");
            changed();
            location.replace("/");
          })}
        />
      </header>
      <nav className="app-tabs" aria-label="App sections">
        <button aria-pressed={tab === "subscriptions"} onClick={() => setTab("subscriptions")}>Subscriptions</button>
        <button aria-pressed={tab === "private"} onClick={() => setTab("private")}>Private Details</button>
      </nav>
      {tab === "private" ? <PrivateDetails key={accountId} accountId={accountId} /> : <>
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
                <p className="muted">{reminderLabel(s)}</p>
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
                    <dd>{s.enabled && s.nextReminder ? date(s.nextReminder) : "Paused"}</dd>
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
                            reminderMode: s.reminderMode,
                            reminderValues: s.reminderValues,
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
                    {h.scheduledDate ? "Alert " + date(h.scheduledDate) : date(h.renewal)} ·{" "}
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
            const parsed = subscription.safeParse(draft);
            if (!parsed.success) {
              setErr(parsed.error.issues.map(issue => issue.message).join(" "));
              return;
            }
            act(async () => {
              await api(
                "subscriptions",
                editing ? "PUT" : "POST",
                editing ? { id: editing._id, data: parsed.data } : parsed.data,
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
          <label>
              Monthly renewal day (1–31)
              <input
                required
                type="number"
                min={1}
                max={31}
                step={1}
                value={draft.renewalDay || ""}
                onChange={(e) =>
                  setDraft({ ...draft, renewalDay: Number(e.target.value) })
                }
              />
          </label>
          <label>
            Reminder type
            <select aria-label="Reminder type" value={draft.reminderMode} onChange={e => {
              const mode = e.target.value as ReminderConfig["reminderMode"];
              setDraft({ ...draft, reminderMode: mode, reminderValues: [mode === "days_before" ? 2 : 1] });
              setErr("");
            }}>
              <option value="days_before">Days before renewal</option>
              <option value="month_dates">Alert date</option>
            </select>
          </label>
          <p id="reminder-help" className="muted">
            {draft.reminderMode === "month_dates"
              ? "Independent monthly alert dates, before, on, or after renewal. Dates missing from a short month use its last day; matching dates send one alert."
              : "Calendar days before each monthly renewal, including dates in the previous month or year."}
            {" "}New or changed schedules start tomorrow in Colombo.
          </p>
          {draft.reminderValues.map((value, index) => (
            <div className="reminder-row" key={index}>
              <label>
                {draft.reminderMode === "month_dates" ? "Alert date (1–31)" : "Days before renewal (1–28)"}
                <input required type="number" min={1} step={1}
                  max={draft.reminderMode === "month_dates" ? 31 : 28}
                  aria-describedby="reminder-help"
                  value={value || ""}
                  onChange={e => setDraft({ ...draft, reminderValues: draft.reminderValues.map((v, i) => i === index ? Number(e.target.value) : v) })}
                />
              </label>
              {index > 0 && <button type="button" aria-label={`Remove reminder ${index + 1}`}
                onClick={() => setDraft({ ...draft, reminderValues: draft.reminderValues.filter((_, i) => i !== index) })}>Remove</button>}
            </div>
          ))}
          <button type="button" disabled={draft.reminderValues.length >= (draft.reminderMode === "month_dates" ? 31 : 28)}
            onClick={() => setDraft({ ...draft, reminderValues: [...draft.reminderValues, 0] })}>+ Add reminder</button>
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
      </>}
    </main>
  );
}
