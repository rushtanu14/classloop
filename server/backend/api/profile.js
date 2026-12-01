import { assertIpRateLimit, json, methodNotAllowed, readJsonBody, requireUser, sendApiError } from "./_shared.js";
import {
  applyManualProGrantToRow,
  isManualProCustomerId,
  isManualProEmail,
  manualProProfileColumns,
} from "./billing/manual-pro.js";
import { validateProfilePatchPayload } from "./validators.js";

const PROFILE_RATE_LIMIT = { endpoint: "profile", limit: 120, windowMs: 60 * 1000 };
const PROFILE_BODY_MAX_BYTES = 2_000;
export const profileSelectColumns =
  "email, role, plan_tier, subscription_status, stripe_customer_id, subscription_id, current_period_end, no_training_on_student_data";

export function billingProfileFromRow(row) {
  const entitledRow = applyManualProGrantToRow(row);
  return {
    tier: entitledRow?.plan_tier || "free",
    status: entitledRow?.subscription_status || "not_configured",
    customerId: entitledRow?.stripe_customer_id || undefined,
    currentPeriodEnd: entitledRow?.current_period_end || undefined,
  };
}

export function profilePatchColumns(payload = {}) {
  const allowed = {};
  if (typeof payload.noTrainingOnStudentData === "boolean") {
    allowed.no_training_on_student_data = payload.noTrainingOnStudentData;
  }
  return allowed;
}

export async function ensureProfile(supabase, user, { retried = false } = {}) {
  const requestedRole = user?.user_metadata?.role;
  const initialRole = ["teacher", "student", "individual"].includes(requestedRole) ? requestedRole : "teacher";
  const { data, error } = await supabase
    .from("classloop_profiles")
    .select(profileSelectColumns)
    .eq("id", user.id)
    .maybeSingle();
  if (error) throw error;
  const authEmail = (user.email || "").trim().toLowerCase();
  if (data && authEmail && (data.email || "").trim().toLowerCase() !== authEmail) {
    // Confirmed auth email change: refresh the profile, and drop an owner grant that belonged to the old address.
    const revokeManualGrant = isManualProCustomerId(data.stripe_customer_id ?? "") && !isManualProEmail(authEmail);
    const { data: refreshed, error: refreshError } = await supabase
      .from("classloop_profiles")
      .update({
        email: user.email || "",
        updated_at: new Date().toISOString(),
        ...(revokeManualGrant
          ? { plan_tier: "free", subscription_status: "not_configured", stripe_customer_id: null, subscription_id: null, current_period_end: null }
          : {}),
      })
      .eq("id", user.id)
      .select(profileSelectColumns)
      .single();
    if (refreshError) throw refreshError;
    return applyManualProGrantToRow(refreshed);
  }
  if (data) return applyManualProGrantToRow(data);

  const { data: inserted, error: insertError } = await supabase
    .from("classloop_profiles")
    .insert({
      id: user.id,
      email: user.email || "",
      role: initialRole,
      plan_tier: "free",
      subscription_status: "not_configured",
      no_training_on_student_data: true,
      ...manualProProfileColumns(user.email || ""),
    })
    .select(profileSelectColumns)
    .single();
  // Two first requests race to insert; the loser re-reads the row the winner created.
  if (insertError?.code === "23505" && !retried) return ensureProfile(supabase, user, { retried: true });
  if (insertError) throw insertError;
  return applyManualProGrantToRow(inserted);
}

export default async function handler(request, response) {
  try {
    assertIpRateLimit(request, response, PROFILE_RATE_LIMIT);
    if (!["GET", "PATCH"].includes(request.method)) return methodNotAllowed(response, ["GET", "PATCH"]);
    const { supabase, user } = await requireUser(request, response, { rateLimit: PROFILE_RATE_LIMIT });

    if (request.method === "GET") {
      const profile = await ensureProfile(supabase, user);
      return json(response, 200, {
        email: profile.email,
        role: profile.role,
        billingProfile: billingProfileFromRow(profile),
        noTrainingOnStudentData: Boolean(profile.no_training_on_student_data),
      });
    }

    if (request.method === "PATCH") {
      const payload = validateProfilePatchPayload(
        await readJsonBody(request, {
          maxBytes: PROFILE_BODY_MAX_BYTES,
          name: "Profile update",
        }),
      );
      const allowed = profilePatchColumns(payload);

      const { data, error } = await supabase
        .from("classloop_profiles")
        .upsert({ id: user.id, email: user.email || "", ...allowed, updated_at: new Date().toISOString() })
        .select(profileSelectColumns)
        .single();
      if (error) throw error;
      const entitledData = applyManualProGrantToRow(data);

      return json(response, 200, {
        email: entitledData.email,
        role: entitledData.role,
        billingProfile: billingProfileFromRow(entitledData),
        noTrainingOnStudentData: Boolean(entitledData.no_training_on_student_data),
      });
    }

    return methodNotAllowed(response, ["GET", "PATCH"]);
  } catch (error) {
    return sendApiError(response, error, "Unable to load account profile.");
  }
}
