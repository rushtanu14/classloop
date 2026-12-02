export const paidSubscriptionStatuses = new Set(["active", "canceling"]);

// Paid plans are off unless CLASSLOOP_BILLING=on; while off every signed-in account gets every Pro feature and checkout is closed.
export function billingEnabled() {
  return process.env.CLASSLOOP_BILLING === "on";
}

export const billingOffMessage = "Paid plans are turned off. Every ClassLoop feature is free.";

export function planTierForSubscriptionStatus(tier = "pro", status = "not_configured") {
  return paidSubscriptionStatuses.has(status) ? tier : "free";
}

export function currentPeriodEnd(subscription) {
  // Stripe API 2025-03-31+ moved the period end onto subscription items; event payloads may still use the older shape.
  const seconds = subscription?.current_period_end ?? subscription?.items?.data?.[0]?.current_period_end;
  return typeof seconds === "number" ? new Date(seconds * 1000).toISOString() : null;
}

export function subscriptionProfilePayload({
  customerId,
  tier = "pro",
  status = "not_configured",
  subscriptionId,
  currentPeriodEndIso,
  updatedAt = new Date().toISOString(),
}) {
  return {
    stripe_customer_id: customerId,
    subscription_id: subscriptionId,
    plan_tier: planTierForSubscriptionStatus(tier, status),
    subscription_status: status,
    current_period_end: currentPeriodEndIso,
    updated_at: updatedAt,
  };
}

export async function applySubscriptionProfileUpdate(supabase, { userId, customerId, ...details }) {
  const payload = subscriptionProfilePayload({ customerId, ...details });
  const query = supabase.from("classloop_profiles").update(payload);
  // A payer-supplied user id must not take over a profile that a different customer is paying for.
  const target = userId
    ? query
        .eq("id", userId)
        .or(`stripe_customer_id.is.null,stripe_customer_id.eq.${customerId},subscription_status.not.in.(active,canceling)`)
    : query.eq("stripe_customer_id", customerId);
  // A late event for an older subscription on the same customer must not downgrade a profile paying for a newer one.
  const guarded = paidSubscriptionStatuses.has(payload.subscription_status)
    ? target
    : target.or(
        `subscription_id.is.null,subscription_id.eq.${details.subscriptionId},subscription_status.not.in.(active,canceling)`,
      );
  const { data, error } = await guarded.select("id");
  if (error) throw error;
  return { payload, matched: data?.length ?? 0 };
}
