"use client";
import { useCallback, useEffect, useState } from "react";
import { api, message } from "./client";
const storageKey = "alert.device";
function deviceId() {
  let id = localStorage.getItem(storageKey);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(storageKey, id);
  }
  return id;
}
function installNeeded() {
  return (
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) &&
    !(
      matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone
    )
  );
}
function supported() {
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}
async function register(sub: PushSubscription) {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const bytes = sub.options.applicationServerKey;
  if (
    !key ||
    !bytes ||
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "") !== key
  )
    throw Error(
      "Device key changed. Disable notifications here, then enable again.",
    );
  const result = await api<{ deviceId: string }>("device", "POST", {
    deviceId: deviceId(),
    endpoint: sub.endpoint,
    keys: sub.toJSON().keys,
  });
  localStorage.setItem(storageKey, result.deviceId);
}
export default function Notifications() {
  const [status, setStatus] = useState("Checking this device…"),
    [busy, setBusy] = useState(true),
    [enabled, setEnabled] = useState(false),
    [hasSub, setHasSub] = useState(false),
    [canEnable, setCanEnable] = useState(false);
  const check = useCallback(async () => {
    setEnabled(false);
    setCanEnable(false);
    if (installNeeded()) {
      setStatus(
        "Install on your iPhone Home Screen, then open the app from its icon.",
      );
      return;
    }
    if (!supported()) {
      setStatus("Web Push is unavailable in this browser.");
      return;
    }
    const reg = await navigator.serviceWorker.register("/sw.js", {
      scope: "/",
    });
    const sub = await reg.pushManager.getSubscription();
    setHasSub(!!sub);
    if (Notification.permission === "denied") {
      setStatus(
        "Permission denied. Allow notifications in device or site settings, then reload.",
      );
      return;
    }
    if (sub && Notification.permission === "granted") {
      await register(sub);
      setEnabled(true);
      setStatus("Notifications enabled on this device.");
    } else {
      setCanEnable(true);
      setStatus("Notifications are off on this device.");
    }
  }, []);
  useEffect(() => {
    check()
      .catch((e) => setStatus(message(e)))
      .finally(() => setBusy(false));
  }, [check]);
  async function act(operation: "enable" | "disable" | "test") {
    setBusy(true);
    try {
      if (operation === "test") {
        await api("test", "POST", { deviceId: deviceId() });
        setStatus("Push service accepted the test. Check your device.");
        return;
      }
      if (operation === "enable") {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          await check();
          return;
        }
        const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
        if (!key) throw Error("Set the public VAPID key and rebuild the app.");
        const reg = await navigator.serviceWorker.ready;
        const sub =
          (await reg.pushManager.getSubscription()) ??
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: Uint8Array.from(
              atob(key.replaceAll("-", "+").replaceAll("_", "/")),
              (c) => c.charCodeAt(0),
            ),
          }));
        setHasSub(true);
        await register(sub);
        setEnabled(true);
        setCanEnable(false);
        setStatus("Notifications enabled on this device.");
      } else {
        const sub = await (
          await navigator.serviceWorker.ready
        ).pushManager.getSubscription();
        await api("device", "DELETE", { deviceId: deviceId() });
        setEnabled(false);
        if (sub && !(await sub.unsubscribe()))
          throw Error(
            "Could not unsubscribe in this browser. Try disabling again.",
          );
        setHasSub(false);
        await check();
      }
    } catch (e) {
      if (
        e instanceof Error &&
        "status" in e &&
        (e.status === 404 || e.status === 410)
      )
        setEnabled(false);
      setStatus(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <p className="eyebrow">This device</p>
      <h2>Notifications</h2>
      <p aria-live="polite">{status}</p>
      <div className="actions">
        {canEnable && !enabled && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => act("enable")}
          >
            Enable notifications
          </button>
        )}
        {enabled && (
          <button disabled={busy} onClick={() => act("test")}>
            Send test
          </button>
        )}
        {hasSub && (
          <button disabled={busy} onClick={() => act("disable")}>
            Disable notifications
          </button>
        )}
      </div>
      <details>
        <summary>Install on iPhone</summary>
        <ol>
          <li>Use Safari on iOS 16.4 or later.</li>
          <li>Tap Share, then Add to Home Screen.</li>
          <li>
            Open the Home Screen app, sign in and tap Enable notifications.
          </li>
        </ol>
      </details>
      <small>
        Delivery requires network access. Focus and device settings can delay
        alerts.
      </small>
    </section>
  );
}
