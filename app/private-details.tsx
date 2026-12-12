"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, message } from "./client";
import { flushSync } from "react-dom";
import { privateContent, privateEntryLimit, type PrivateContent, type PrivateSummary } from "@/lib/private-input";

const empty = (): PrivateContent => ({ title: "", username: "", password: "", notes: "" });
type Mode = "create" | "view" | "edit" | "delete" | null;
export default function PrivateDetails({ accountId }: { accountId: string }) {
  const [items, setItems] = useState<PrivateSummary[]>([]), [search, setSearch] = useState("");
  const [mode, setMode] = useState<Mode>(null), [content, setContent] = useState<PrivateContent>(empty);
  const [id, setId] = useState(""), [busy, setBusy] = useState(false), [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(""), [status, setStatus] = useState(""), [show, setShow] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), epoch = useRef(0), pending = useRef<AbortController | null>(null);
  const alive = useRef(false);

  function cancel() { epoch.current++; pending.current?.abort(); pending.current = null; }
  function clear() {
    cancel(); setItems([]); setSearch(""); setContent(empty()); setId(""); setMode(null);
    setShow(false); setError(""); setStatus(""); setLoaded(false); setBusy(false);
  }
  async function request<T>(data: unknown, receive: (result: T) => void) {
    cancel();
    const generation = epoch.current, controller = new AbortController();
    pending.current = controller; setBusy(true); setError(""); setStatus("");
    try {
      const result = await api<T>("private-details", "POST", data, accountId, controller.signal);
      if (alive.current && generation === epoch.current && !controller.signal.aborted && document.visibilityState === "visible") receive(result);
    } catch (e) {
      if (alive.current && generation === epoch.current && !controller.signal.aborted) setError(message(e));
    } finally {
      if (alive.current && generation === epoch.current) { setBusy(false); pending.current = null; }
    }
  }
  function load(query = "") {
    if (document.visibilityState !== "visible") return;
    void request<{ items: PrivateSummary[] }>({ operation: "list", search: query }, result => { setItems(result.items); setLoaded(true); });
  }
  useEffect(() => {
    alive.current = true; load();
    const hide = () => {
      if (document.visibilityState === "hidden") flushSync(clear);
      else load();
    };
    const erase = () => flushSync(clear);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", erase);
    window.addEventListener("private-details-clear", erase);
    return () => {
      alive.current = false; cancel();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", erase);
      window.removeEventListener("private-details-clear", erase);
    };
    // Each account receives an isolated component instance and request generation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);
  useEffect(() => {
    if (mode && !dialog.current?.open) dialog.current?.showModal();
    if (!mode) dialog.current?.close();
  }, [mode]);
  useEffect(() => {
    if (!show) return;
    const timer = setTimeout(() => setShow(false), 20000);
    return () => clearTimeout(timer);
  }, [show]);
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 4000);
    return () => clearTimeout(timer);
  }, [status]);
  function close() {
    cancel(); setMode(null); setContent(empty()); setId(""); setShow(false); setStatus(""); setError(""); setBusy(false);
  }
  function open(item: PrivateSummary, next: Mode) {
    setContent(empty()); setId(item.id); setShow(false); setError(""); setStatus(""); setMode(next);
    if (next === "delete") return;
    void request<{ content: PrivateContent }>({ operation: "view", id: item.id }, result => setContent(result.content));
  }
  async function copy() {
    const generation = epoch.current;
    try {
      if (!navigator.clipboard?.writeText) throw Error();
      await navigator.clipboard.writeText(content.password);
      if (alive.current && generation === epoch.current) setStatus("Password copied.");
    } catch {
      if (alive.current && generation === epoch.current) setStatus("Could not copy. Reveal the password and copy it manually.");
    }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    const parsed = privateContent.safeParse(content);
    if (!parsed.success) { setError("Enter a title and at least one detail. Check the field length limits."); return; }
    void request({ operation: mode === "create" ? "create" : "edit", ...(mode === "create" ? {} : { id }), content: parsed.data }, () => {
      close(); load(search);
    });
  }
  const readonly = mode === "view";
  return (
    <section className="private-details stack" aria-labelledby="private-title">
      <div className="section-head">
        <div><h1 id="private-title">Private Details</h1><p>These entries belong to your current account.</p></div>
        <button className="primary" disabled={busy} onClick={() => { close(); setMode("create"); }}>Add detail</button>
      </div>
      <form className="private-search" role="search" onSubmit={event => { event.preventDefault(); load(search); }}>
        <label>Search by title or username<input type="search" maxLength={320} value={search} onChange={event => setSearch(event.target.value)} autoComplete="off" /></label>
        <button type="submit" disabled={busy}>Search</button>
      </form>
      <small>Save up to {privateEntryLimit} entries. Open an entry to see its full details.</small>
      {busy && <p role="status">Loading Private Details…</p>}
      {!mode && error && <div role="alert">{error} <button onClick={() => load(search)}>Try again</button></div>}
      {loaded && !busy && !items.length && <p>{search ? "No matching details." : "No private details yet. Add an entry to get started."}</p>}
      <div className="private-list">
        {items.map(item => <article className="card" key={item.id}>
          <h2>{item.title}</h2>{item.username && <p className="private-username">{item.username}</p>}
          <div className="actions">
            <button disabled={busy} onClick={() => open(item, "view")}>View</button>
            <button disabled={busy} onClick={() => open(item, "edit")}>Edit</button>
            <button disabled={busy} className="danger" onClick={() => open(item, "delete")}>Delete</button>
          </div>
        </article>)}
      </div>
      <dialog className="private-dialog" ref={dialog} aria-labelledby="private-dialog-title" onCancel={event => { event.preventDefault(); close(); }}>
        {mode === "delete" ? <div className="stack">
          <h2 id="private-dialog-title">Delete detail?</h2><p>This permanently removes the saved entry.</p>
          {error && <p role="alert">{error}</p>}
          <div className="actions"><button className="danger" disabled={busy} onClick={() => void request({ operation: "delete", id }, () => { close(); load(search); })}>{busy ? "Deleting…" : "Confirm delete"}</button><button onClick={close}>Cancel</button></div>
        </div> : mode && <form className="stack" onSubmit={save} autoComplete="off">
          <h2 id="private-dialog-title">{mode === "create" ? "Add detail" : readonly ? "View detail" : "Edit detail"}</h2>
          {busy ? <p role="status">Loading…</p> : <>
            <label>Title<input name="detailTitle" required maxLength={160} readOnly={readonly} value={content.title} onChange={e => setContent({ ...content, title: e.target.value })} /></label>
            <label>Username / Email<input name="detailUsername" maxLength={320} readOnly={readonly} value={content.username} autoCapitalize="none" spellCheck={false} onChange={e => setContent({ ...content, username: e.target.value })} /></label>
            <div className="password"><label htmlFor="detail-password">Password</label><div>
              <input id="detail-password" name="detailPassword" type={show ? "text" : "password"} maxLength={2048} autoComplete="off" spellCheck={false} autoCapitalize="none" readOnly={readonly} value={content.password} onChange={e => setContent({ ...content, password: e.target.value })} />
              <button type="button" aria-controls="detail-password" aria-label={show ? "Hide detail password" : "Show detail password"} onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
            </div></div>
            <button type="button" disabled={!content.password} onClick={() => void copy()}>Copy password</button>
            <div className="private-notes"><label htmlFor="detail-notes">Notes</label><textarea id="detail-notes" name="detailNotes" rows={5} maxLength={8000} readOnly={readonly} value={content.notes} spellCheck={false} onChange={e => setContent({ ...content, notes: e.target.value })} /></div>
          </>}
          {status && <p role="status">{status}</p>}{error && <p role="alert">{error}</p>}
          <div className="actions">
            {readonly ? <button type="button" disabled={busy || !content.title} onClick={event => { event.preventDefault(); setShow(false); setStatus(""); setMode("edit"); }}>Edit detail</button> : <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save detail"}</button>}
            <button type="button" onClick={close}>Close</button>
          </div>
        </form>}
      </dialog>
    </section>
  );
}
