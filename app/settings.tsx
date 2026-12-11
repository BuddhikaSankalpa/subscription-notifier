"use client";
import { useState } from "react";
import { Name, Password, changed } from "./fields";
import { api, message } from "./client";
import { passwordChange, passwordHelp } from "@/lib/password";
export default function Settings({
  name,
  id,
  rename,
  close,
}: {
  name: string;
  id: string;
  rename: (n: string) => void;
  close: () => void;
}) {
  const [busy, setBusy] = useState(""),
    [err, setErr] = useState(""),
    [success, setSuccess] = useState("");
  async function save(form: HTMLFormElement, action: string) {
    setBusy(action);
    setErr("");
    setSuccess("");
    try {
      const values = Object.fromEntries(new FormData(form));
      if (action === "password") {
        const parsed = passwordChange.safeParse(values);
        if (!parsed.success) throw Error(parsed.error.issues[0].message);
      }
      const result = await api<{ name: string }>(action, "PUT", values);
      if (action === "name") {
        rename(result.name);
        setSuccess("Name updated.");
      } else {
        changed();
        location.replace("/?changed=" + id);
      }
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy("");
    }
  }
  return (
    <main className="shell settings">
      <section className="hero">
        <p className="eyebrow">{name}</p>
        <h1>Account settings</h1>
      </section>
      <div className="stack">
        <button disabled={!!busy} onClick={close}>
          ← Back to dashboard
        </button>
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void save(e.currentTarget, "name");
          }}
        >
          <h2>Display name</h2>
          <Name key={name} initial={name} />
          <small>This name is visible on the account list.</small>
          <button type="submit" disabled={!!busy}>
            {busy === "name" ? "Saving…" : "Save name"}
          </button>
          {success && <p role="status">{success}</p>}
        </form>
        {err && <p role="alert">{err}</p>}
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void save(e.currentTarget, "password");
          }}
        >
          <h2>Change password</h2>
          <Password fresh label="New password" />
          <Password fresh name="confirm" label="Confirm new password" />
          <small>
            {passwordHelp} You’ll need to sign in again on every device
            and re-enable notifications here.
          </small>
          <button type="submit" disabled={!!busy}>
            {busy === "password" ? "Changing password…" : "Change password"}
          </button>
        </form>
      </div>
    </main>
  );
}
