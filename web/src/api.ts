import type { NewNotification, Notification, Stats, Status } from "./types";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `HTTP ${res.status}`);
  return { status: res.status, data: data as T };
}

export interface ListQuery {
  status?: Status;
  recipient?: string;
}

export async function listNotifications(query: ListQuery = {}): Promise<Notification[]> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.recipient?.trim()) params.set("recipient", query.recipient.trim());
  const suffix = params.size > 0 ? `?${params}` : "";
  return (await request<{ notifications: Notification[] }>(`/notifications${suffix}`)).data.notifications;
}

export async function getStats(): Promise<Stats> {
  return (await request<Stats>("/stats")).data;
}

export interface SendResult {
  /** 202 = accepted and queued, 200 = the same Idempotency-Key was already used with this payload. */
  replay: boolean;
  notification: Notification;
}

export async function sendNotification(idempotencyKey: string, input: NewNotification): Promise<SendResult> {
  const { data, status } = await request<{ notification: Notification }>("/notifications", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify(input)
  });
  return { notification: data.notification, replay: status === 200 };
}

export async function retryNotification(id: string): Promise<Notification> {
  return (await request<{ notification: Notification }>(`/notifications/${id}/retry`, { method: "POST" })).data.notification;
}
