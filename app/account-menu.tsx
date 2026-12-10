"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

export default function AccountMenu({
  name,
  busy,
  onSettings,
  onLogout,
}: {
  name?: string;
  busy: boolean;
  onSettings: () => void;
  onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const settings = useRef<HTMLButtonElement>(null);
  const logout = useRef<HTMLButtonElement>(null);
  const firstFocus = useRef(0);
  const label = "Account menu" + (name ? " for " + name : "");
  const items = () => [settings.current, logout.current].filter(
    (item): item is HTMLButtonElement => !!item && !item.disabled,
  );

  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const enabled = items();
    enabled[firstFocus.current === -1 ? enabled.length - 1 : 0]?.focus();
    function outside(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      // Let Tab move to the dashboard; Shift+Tab returns to the menu trigger.
      if (event.shiftKey) {
        event.preventDefault();
        close(true);
      } else close();
      return;
    }
    const enabled = items();
    const current = enabled.findIndex(item => item === document.activeElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = (current + 1) % enabled.length; break;
      case "ArrowUp": next = (current - 1 + enabled.length) % enabled.length; break;
      case "Home": next = 0; break;
      case "End": next = enabled.length - 1; break;
      default: return;
    }
    event.preventDefault();
    enabled[next]?.focus();
  }

  return (
    <div className="account-menu" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="account-trigger"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={busy}
        onClick={() => {
          firstFocus.current = 0;
          if (open) close(true);
          else setOpen(true);
        }}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            firstFocus.current = event.key === "ArrowUp" ? -1 : 0;
            setOpen(true);
          }
        }}
      >
        <span className="account-trigger-name" aria-hidden="true">{name}</span>
        <span className="account-avatar" aria-hidden="true">
          {Array.from(name?.trim() ?? "")[0]?.toUpperCase() ?? "?"}
        </span>
      </button>
      {open && (
        <div id={id} className="account-dropdown" role="menu" aria-label="Account" onKeyDown={navigate}>
          <div className="account-menu-heading" role="presentation">
            <p>Signed in as</p>
            <strong className="account-current-name">{name ?? "Your account"}</strong>
          </div>
          <button
            ref={settings}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={!name || busy}
            onClick={() => { close(true); onSettings(); }}
          >
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <circle cx="12" cy="8" r="4" />
              <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
            </svg>
            Account settings
          </button>
          <div role="separator" className="account-menu-separator" />
          <button
            ref={logout}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="account-logout"
            disabled={busy}
            onClick={() => { close(true); onLogout(); }}
          >
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M9 12h12m-4-4 4 4-4 4" />
            </svg>
            Switch account / Log out
          </button>
        </div>
      )}
    </div>
  );
}
