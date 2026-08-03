/**
 * Client half of the EvalFlow device authorization flow (RFC 8628).
 *
 * The server has no browser, so it asks the backend for a short user code,
 * the human approves it in a signed-in tab, and the server polls until the
 * backend hands over a long-lived `ef_live_...` key.
 */
import { saveCredential, type StoredCredential } from "./credentials.js";

export interface DeviceCodeGrant {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

export interface DeviceTokenGrant {
  access_token: string;
  token_type: string;
  credential_id: string;
  uid: string;
  email: string | null;
}

/** States a single poll can land in, per RFC 8628 §3.5. */
export type PollOutcome =
  | { status: "authorized"; grant: DeviceTokenGrant }
  | { status: "pending" }
  | { status: "slow_down" }
  | { status: "denied"; message: string }
  | { status: "expired"; message: string }
  | { status: "error"; message: string };

/** What a bounded poll loop can settle on — it handles `slow_down` itself. */
export type SettledOutcome = Exclude<PollOutcome, { status: "slow_down" }>;

export async function requestDeviceCode(
  baseUrl: string,
  clientName: string
): Promise<DeviceCodeGrant> {
  const res = await fetch(`${baseUrl}/api/auth/device/code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: clientName }),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      `Could not start sign-in (HTTP ${res.status}). ${text || res.statusText}`
    );
  }
  return JSON.parse(text) as DeviceCodeGrant;
}

export async function pollOnce(baseUrl: string, deviceCode: string): Promise<PollOutcome> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/auth/device/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_code: deviceCode }),
    });
  } catch (err) {
    // A blip mid-poll shouldn't abort a 15-minute window; treat it as pending.
    return { status: "pending" };
  }

  const text = await res.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return { status: "error", message: `Unexpected response from EvalFlow: ${text.slice(0, 200)}` };
  }

  if (res.ok) {
    return { status: "authorized", grant: payload as unknown as DeviceTokenGrant };
  }

  const description = String(payload.error_description ?? res.statusText);
  switch (payload.error) {
    case "authorization_pending":
      return { status: "pending" };
    case "slow_down":
      return { status: "slow_down" };
    case "access_denied":
      return { status: "denied", message: description };
    case "expired_token":
      return { status: "expired", message: description };
    default:
      return { status: "error", message: description };
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface PollUntilOptions {
  /** Give up after this long. Bounded so an MCP tool call can't hang forever. */
  timeoutMs: number;
  intervalMs: number;
  signal?: AbortSignal;
}

/**
 * Poll until the user acts, the code expires, or we hit `timeoutMs`.
 * Returns `pending` on timeout — the device code is still live, so the caller
 * can resume polling rather than restarting the flow.
 */
export async function pollUntilAuthorized(
  baseUrl: string,
  deviceCode: string,
  options: PollUntilOptions
): Promise<SettledOutcome> {
  const deadline = Date.now() + options.timeoutMs;
  let interval = options.intervalMs;

  while (Date.now() < deadline) {
    if (options.signal?.aborted) return { status: "pending" };

    const outcome = await pollOnce(baseUrl, deviceCode);
    if (outcome.status === "slow_down") {
      interval += 5_000;
    } else if (outcome.status !== "pending") {
      return outcome;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(interval, remaining));
  }

  return { status: "pending" };
}

export function persistGrant(
  baseUrl: string,
  grant: DeviceTokenGrant
): StoredCredential {
  const credential: StoredCredential = {
    access_token: grant.access_token,
    uid: grant.uid || undefined,
    email: grant.email ?? undefined,
    credential_id: grant.credential_id,
    created_at: new Date().toISOString(),
  };
  saveCredential(baseUrl, credential);
  return credential;
}
