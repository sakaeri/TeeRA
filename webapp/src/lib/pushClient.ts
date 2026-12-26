// ブラウザのPush購読まわりの共通ロジック。PushNotificationToggle（account
// 設定の手動ON/OFF）とPushNotificationPrompt（初回ログイン時の自動案内）の
// 両方から使う。

function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
}

export function pushSupported() {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window;
}

export type SubscribeResult = { ok: true } | { ok: false; reason: "denied" | "server" | "error" };

export async function subscribeToPush(vapidPublicKey: string): Promise<SubscribeResult> {
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return { ok: false, reason: "denied" };

    const reg = await navigator.serviceWorker.register("/sw.js");
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
    const res = await registerSubscription(sub);
    if (!res.ok) return { ok: false, reason: "server" };
    return { ok: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}

function registerSubscription(sub: PushSubscription) {
  const json = sub.toJSON();
  return fetch("/api/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
  });
}

// ログアウトすると、この端末へのお知らせはサーバー側で止まる。通知をオンにしたままの端末なら、
// 次にログインした人の分として届くように戻す（オフにした端末には購読が残っていないので、何もしない）
export async function reattachPushToThisDevice() {
  try {
    if (!pushSupported() || Notification.permission !== "granted") return;
    const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
    if (sub) await registerSubscription(sub);
  } catch {
    // 次に開いた時にまた試す
  }
}

// この端末の通知の宛先。ログアウトする時に、サーバー側で止めるために渡す
// （調べるのに時間がかかっても、ログアウトは止めない）
export async function thisDevicePushEndpoint(): Promise<string | undefined> {
  const find = async () => {
    if (!pushSupported()) return undefined;
    return (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription())?.endpoint;
  };
  return Promise.race([
    find().catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2000)),
  ]);
}

export async function unsubscribeFromPush(): Promise<boolean> {
  try {
    const reg = await navigator.serviceWorker.register("/sw.js");
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await fetch("/api/push/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
      await sub.unsubscribe();
    }
    return true;
  } catch {
    return false;
  }
}

export async function getExistingSubscription() {
  const reg = await navigator.serviceWorker.register("/sw.js");
  return reg.pushManager.getSubscription();
}
