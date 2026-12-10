"use client";
import { useEffect, useRef, useState } from "react";
import { api, bounded, RequestError } from "./client";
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
    "ServiceWorkerRegistration" in window &&
    "PushManager" in window &&
    "Notification" in window
  );
}
async function register(sub: PushSubscription, enable: boolean) {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!key)
    throw new RequestError("Missing public VAPID key. Rebuild the app.");
  const bytes = sub.options.applicationServerKey;
  if (
    !bytes ||
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "") !== key
  )
    throw new RequestError(
      "Device key changed. Disable notifications here, then enable again.",
    );
  const result = await api<{ deviceId: string }>("device", "POST", {
    enable,
    endpoint: sub.endpoint,
    keys: sub.toJSON().keys,
  });
  return { deviceId: result.deviceId, endpoint: sub.endpoint };
}

async function browserStep<T>(fn: () => Promise<T>, label: string, ms = 10000) {
  try {
    return await bounded(fn(), label + " timed out. Try again.", ms);
  } catch (e) {
    if (e instanceof RequestError) throw e;
    throw new RequestError(
      label + " failed. Check device settings and try again.",
    );
  }
}

type Operation = "check" | "test" | "enable" | "disable";
export default function Notifications() {
  const [status, setStatus] = useState("Checking this device…"),
    [busy, setBusy] = useState<Operation | null>("check"),
    [hasSub, setHasSub] = useState(false),
    [canEnable, setCanEnable] = useState(false),
    [signIn, setSignIn] = useState(false),
    running = useRef(false);

  useEffect(() => {
    void act("check");
  }, []);

  async function act(operation: Operation) {
    if (running.current) return;
    running.current = true;
    setBusy(operation);
    setSignIn(false);
    setStatus(
      {
        check: "Checking this device…",
        test: "Sending…",
        enable: "Enabling notifications…",
        disable: "Disabling notifications…",
      }[operation],
    );
    try {
      if (installNeeded())
        throw new RequestError(
          "Add this app to your Home Screen and open it from its icon.",
        );
      if (
        !supported() ||
        !("showNotification" in ServiceWorkerRegistration.prototype)
      )
        throw new RequestError("Web Push is unavailable in this browser.");

      let permission = Notification.permission;
      // Keep the permission prompt in the original tap, before any worker awaits.
      if (operation === "enable" && permission === "default")
        permission = await browserStep(
          () => Notification.requestPermission(),
          "Permission request",
          60000,
        );
      if (operation !== "disable" && permission !== "granted") {
        setCanEnable(permission === "default");
        throw new RequestError(
          permission === "denied"
            ? "Permission denied. Allow notifications in device settings, then reload."
            : "Permission required. Tap Enable notifications.",
        );
      }

      const worker = navigator.serviceWorker;
      await browserStep(
        () => worker.register("/sw.js", { scope: "/" }),
        "Service worker registration",
      );
      const reg = await browserStep(
        () => worker.ready,
        "Service worker activation",
      );
      if (!reg.active || !reg.pushManager)
        throw new RequestError(
          "The service worker is not ready for push. Reload and retry.",
        );
      let sub = await browserStep(
        () => reg.pushManager.getSubscription(),
        "Checking the browser subscription",
      );
      setHasSub(!!sub);
      setCanEnable(!sub);
      if (operation === "disable") {
        await api("device", "DELETE");
        if (
          sub &&
          !(await browserStep(() => sub!.unsubscribe(), "Unsubscribing"))
        )
          throw new RequestError("Could not unsubscribe. Try disabling again.");
        setHasSub(false);
        setCanEnable(true);
        setStatus("Notifications disabled on this device.");
        return;
      }
      if (!sub) {
        if (operation !== "enable")
          throw new RequestError(
            "No push subscription on this device. Tap Enable notifications.",
          );
        const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
        if (!key)
          throw new RequestError("Missing public VAPID key. Rebuild the app.");
        sub = await browserStep(
          () =>
            reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: Uint8Array.from(
                atob(key.replaceAll("-", "+").replaceAll("_", "/")),
                (c) => c.charCodeAt(0),
              ),
            }),
          "Creating the push subscription",
        );
        setHasSub(true);
        setCanEnable(false);
      }
      const ref = await register(sub, operation === "enable");
      if (operation === "test") {
        await api("test", "POST", ref);
        setStatus("Test sent to push service. Check Notification Centre.");
      } else {
        setStatus("Notifications enabled on this device.");
      }
    } catch (e) {
      if (e instanceof RequestError && (e.status === 404 || e.status === 409)) {
        setCanEnable(true);
        setHasSub(false);
      }
      setSignIn(e instanceof RequestError && e.status === 401);
      setStatus(
        e instanceof RequestError
          ? e.message
          : "Cannot read or save this device’s subscription. Check site storage and reload.",
      );
    } finally {
      running.current = false;
      setBusy(null);
    }
  }
  return (
    <section className="panel">
      <p className="eyebrow">This device</p>
      <h2>Notifications</h2>
      <p role="status" aria-live="polite">
        {status}
      </p>
      {signIn && <a href="/login">Sign in again</a>}
      <div className="actions">
        {canEnable && (
          <button
            type="button"
            className="primary"
            disabled={!!busy}
            onClick={() => act("enable")}
          >
            Enable notifications
          </button>
        )}
        <button type="button" disabled={!!busy} onClick={() => act("test")}>
          {busy === "test" ? "Sending…" : "Send test notification"}
        </button>
        {hasSub && (
          <button
            type="button"
            disabled={!!busy}
            onClick={() => act("disable")}
          >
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
        Switching accounts or logging out stops reminders on this device.
        Closing the app keeps them on.
      </small>
      <small>
        Delivery requires network access. Focus and device settings can delay
        alerts.
      </small>
    </section>
  );
}
