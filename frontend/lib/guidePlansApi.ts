import { apiFetch } from "./api";
import type { GoalPreview, GuidePlan, PlanSummary, SharedTrip } from "./guidePlans";
import type { TrailListItem } from "./trailsApi";

const BASE = "/api/guide/plans";

/** Trekly Guide plans (backend app/routers/guide_plans.py). Owner-only, except shared trips. */
export const guidePlansApi = {
  previewGoal: (trail: string, target_date: string, hikes_per_week = 1) =>
    apiFetch<GoalPreview>(`${BASE}/goal/preview`, { method: "POST", body: { trail, target_date, hikes_per_week }, auth: true }),
  startGoal: (trail: string, target_date: string, hikes_per_week = 1) =>
    apiFetch<GuidePlan>(`${BASE}/goal`, { method: "POST", body: { trail, target_date, hikes_per_week }, auth: true }),
  startTrip: (body: { trail: string; date: string; start_time?: string | null; return_time?: string | null; party?: string | null }) =>
    apiFetch<GuidePlan>(`${BASE}/trip`, { method: "POST", body, auth: true }),
  list: (signal?: AbortSignal) => apiFetch<PlanSummary[]>(BASE, { auth: true, signal }),
  get: (id: string, signal?: AbortSignal) => apiFetch<GuidePlan>(`${BASE}/${id}`, { auth: true, signal }),
  update: (id: string, body: Record<string, unknown>) =>
    apiFetch<GuidePlan>(`${BASE}/${id}`, { method: "PATCH", body, auth: true }),
  remove: (id: string) => apiFetch<void>(`${BASE}/${id}`, { method: "DELETE", auth: true }),
  markStep: (id: string, stepId: string, status: "done" | "skipped") =>
    apiFetch<GuidePlan>(`${BASE}/${id}/steps/${stepId}`, { method: "PATCH", body: { status }, auth: true }),
  alternatives: (id: string, stepId: string) =>
    apiFetch<TrailListItem[]>(`${BASE}/${id}/steps/${stepId}/alternatives`, { auth: true }),
  swap: (id: string, stepId: string, trail: string) =>
    apiFetch<GuidePlan>(`${BASE}/${id}/steps/${stepId}/swap`, { method: "POST", body: { trail }, auth: true }),
  share: (id: string) =>
    apiFetch<{ token: string; expires_at: string }>(`${BASE}/${id}/share`, { method: "POST", auth: true }),
  revokeShare: (id: string) => apiFetch<void>(`${BASE}/${id}/share`, { method: "DELETE", auth: true }),
  answerShareOffer: (id: string, answer: "shared" | "dismissed") =>
    apiFetch<void>(`${BASE}/${id}/share-offer`, { method: "POST", body: { answer }, auth: true }),
  shared: (token: string, signal?: AbortSignal) =>
    apiFetch<SharedTrip>(`/api/guide/shared-trips/${encodeURIComponent(token)}`, { signal }),
};
