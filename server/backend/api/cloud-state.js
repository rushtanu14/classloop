import { assertIpRateLimit, httpError, json, methodNotAllowed, readJsonBody, requireUser, sendApiError } from "./_shared.js";
import { billingEnabled, paidSubscriptionStatuses } from "./billing/entitlements.js";
import { billingProfileFromRow, ensureProfile } from "./profile.js";
import { validateCloudWorkspaceStatePayload } from "./validators.js";

const CLOUD_STATE_RATE_LIMIT = { endpoint: "cloud-state", limit: 120, windowMs: 60 * 1000 };
const CLOUD_STATE_BODY_MAX_BYTES = 3_500_000;
export const cloudSyncProRequiredMessage =
  "Cloud sync is a Pro feature. Upgrade to Pro in Plan options to upload this workspace. You can still download or delete your existing cloud copy.";

// Same rule as the client's isPaidPlan, read from the server-owned profile (manual-Pro grants included).
export function hasPaidCloudSync(profileRow) {
  if (!billingEnabled()) return true;
  const billing = billingProfileFromRow(profileRow);
  return Boolean(billing.customerId) && billing.tier === "pro" && paidSubscriptionStatuses.has(billing.status);
}

// The version travels in the body and query string because the desktop proxies drop custom headers.
export function cloudStateReadResponse(row) {
  return {
    state: row?.state ?? null,
    updatedAt: typeof row?.updated_at === "string" ? row.updated_at : null,
  };
}

export function expectedUpdatedAtFromRequest(request) {
  const value =
    request.query?.expectedUpdatedAt ??
    new URL(request.url || "/", "https://classloop.local").searchParams.get("expectedUpdatedAt");
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 40 || !Number.isFinite(Date.parse(value))) {
    throw httpError(400, "expectedUpdatedAt must be the updatedAt value from the last cloud read or write.");
  }
  return value;
}

// Compare-and-swap: update only the version the client last saw, insert only when it saw no row.
export async function writeWorkspaceState(supabase, ownerId, state, expectedUpdatedAt) {
  const updatedAt = new Date().toISOString();
  const table = supabase.from("classloop_workspace_state");
  const { data, error } = expectedUpdatedAt
    ? await table
        .update({ state, updated_at: updatedAt })
        .eq("owner_id", ownerId)
        .eq("updated_at", expectedUpdatedAt)
        .select("owner_id")
    : await table.insert({ owner_id: ownerId, state, updated_at: updatedAt }).select("owner_id");
  if (error?.code === "23505" || (!error && !data?.length)) {
    throw httpError(409, "The cloud copy changed since this device last synced. Download it first, or confirm the overwrite.");
  }
  if (error) throw error;
  return updatedAt;
}

// authenticate is injectable so tests can run the handler without a live Supabase project.
export function createCloudStateHandler({ authenticate = requireUser } = {}) {
  return async function handler(request, response) {
    try {
      assertIpRateLimit(request, response, CLOUD_STATE_RATE_LIMIT);
      if (!["GET", "PUT", "DELETE"].includes(request.method)) return methodNotAllowed(response, ["GET", "PUT", "DELETE"]);
      const { supabase, user } = await authenticate(request, response, { rateLimit: CLOUD_STATE_RATE_LIMIT });

      if (request.method === "GET") {
        const { data, error } = await supabase
          .from("classloop_workspace_state")
          .select("state, updated_at")
          .eq("owner_id", user.id)
          .maybeSingle();
        if (error) throw error;
        return json(response, 200, cloudStateReadResponse(data));
      }

      if (request.method === "PUT") {
        // Multi-device sync is Pro. GET stays open so a downgraded account can still download its cloud copy.
        if (!hasPaidCloudSync(await ensureProfile(supabase, user))) {
          throw httpError(403, cloudSyncProRequiredMessage);
        }
        const expectedUpdatedAt = expectedUpdatedAtFromRequest(request);
        const payload = validateCloudWorkspaceStatePayload(
          await readJsonBody(request, {
            maxBytes: CLOUD_STATE_BODY_MAX_BYTES,
            name: "Cloud workspace state",
          }),
          { ownerEmail: user.email },
        );
        const updatedAt = await writeWorkspaceState(supabase, user.id, payload, expectedUpdatedAt);
        return json(response, 200, { ok: true, updatedAt });
      }

      if (request.method === "DELETE") {
        // No Pro check: a Free account cannot overwrite its cloud copy, so it must still be able to remove it.
        const { error } = await supabase.from("classloop_workspace_state").delete().eq("owner_id", user.id);
        if (error) throw error;
        return json(response, 200, { ok: true });
      }

      return methodNotAllowed(response, ["GET", "PUT", "DELETE"]);
    } catch (error) {
      return sendApiError(response, error, "Cloud sync failed.");
    }
  };
}

export default createCloudStateHandler();
