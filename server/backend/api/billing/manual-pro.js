export function normalizeManualProEmail(email = "") {
  return String(email).trim().toLowerCase();
}

// Server-only, comma-separated owner grant list. Read per call so tests and redeploys pick up changes.
export function isManualProEmail(email = "") {
  const normalized = normalizeManualProEmail(email);
  if (!normalized) return false;
  return String(process.env.CLASSLOOP_MANUAL_PRO_EMAILS || "")
    .split(",")
    .map(normalizeManualProEmail)
    .includes(normalized);
}

export function manualProCustomerId(email = "") {
  const normalized = normalizeManualProEmail(email);
  if (!isManualProEmail(normalized)) return "";
  return `manual_pro_${normalized.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
}

export function isManualProCustomerId(customerId = "") {
  return String(customerId).startsWith("manual_pro_");
}

export function manualProProfileColumns(email = "") {
  const customerId = manualProCustomerId(email);
  if (!customerId) return {};
  return {
    plan_tier: "pro",
    subscription_status: "active",
    stripe_customer_id: customerId,
    subscription_id: "manual_pro_owner_grant",
    current_period_end: null,
  };
}

export function applyManualProGrantToRow(row) {
  if (!row || !isManualProEmail(row.email)) return row;
  const customerId = String(row.stripe_customer_id ?? "");
  const subscriptionId = String(row.subscription_id ?? "");
  const hasPaidStripeSubscription =
    customerId &&
    subscriptionId &&
    !isManualProCustomerId(customerId) &&
    !isManualProCustomerId(subscriptionId) &&
    ["active", "canceling"].includes(row.subscription_status);
  if (hasPaidStripeSubscription) return row;
  return {
    ...row,
    ...manualProProfileColumns(row.email),
  };
}
