"use client";
import { useState } from "react";
import { api, message } from "../client";
export default function Login() {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <main className="login-shell">
      <section className="login-card">
        <div className="brand">
          <img src="/icon-192.png" alt="" />
          Subscription Alert
        </div>
        <div>
          <p className="eyebrow">Owner access</p>
          <h1>Sign in</h1>
        </div>
        <p className="muted">
          Enter your personal password to view your renewals.
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const password = new FormData(e.currentTarget).get("password");
            setBusy(true);
            setError("");
            try {
              await api("login", "POST", { password });
              location.replace("/");
            } catch (err) {
              setError(message(err));
              setBusy(false);
            }
          }}
        >
          <label>
            Password
            <input
              autoComplete="current-password"
              required
              type="password"
              name="password"
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy} type="submit">
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </section>
    </main>
  );
}
