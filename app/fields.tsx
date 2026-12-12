"use client";
import { useState, useId } from "react";
import { passwordMin, passwordMax } from "@/lib/password";
export function Password({
  name = "password",
  label = "Password",
  fresh = false,
}: {
  name?: string;
  label?: string;
  fresh?: boolean;
}) {
  const [show, setShow] = useState(false),
    id = useId();
  return (
    <div className="password">
      <label htmlFor={id}>{label}</label>
      <div>
        <input
          id={id}
          name={name}
          required
          autoComplete={fresh ? "new-password" : "current-password"}
          type={show ? "text" : "password"}
          minLength={fresh ? passwordMin : 1}
          maxLength={fresh ? passwordMax : 1024}
        />
        <button
          type="button"
          aria-controls={id}
          aria-label={(show ? "Hide " : "Show ") + label}
          onClick={() => setShow(!show)}
        >
          {show ? "Hide" : "Show"}
        </button>
      </div>
    </div>
  );
}
export function Name({ initial = "" }: { initial?: string }) {
  return (
    <label>
      Name
      <input
        name="name"
        required
        maxLength={40}
        defaultValue={initial}
        autoComplete="username"
      />
    </label>
  );
}
export const tabId = Math.random().toString(36);
export function changed() {
  window.dispatchEvent(new Event("private-details-clear"));
  if ("BroadcastChannel" in window) {
    const channel = new BroadcastChannel("account-change");
    channel.postMessage(tabId);
    channel.close();
  }
}
