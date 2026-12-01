import { assertIpRateLimit, getSupabaseAdmin, httpError, json, methodNotAllowed, readRawBody, requiredEnv } from "../_shared.js";
import { applySubscriptionProfileUpdate, currentPeriodEnd } from "./entitlements.js";
import { createStripeClient } from "./stripe-client.js";

const maxWebhookBodyBytes = 1_048_576;
const WEBHOOK_RATE_LIMIT = { endpoint: "stripe-webhook", limit: 300, windowMs: 60 * 1000 };
const supabaseUserIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const config = {
  api: {
    bodyParser: false,
  },
};

export function subscriptionIdFromInvoice(invoice) {
  const legacySubscription = invoice?.subscription;
  const parentSubscription = invoice?.parent?.subscription_details?.subscription;
  if (typeof legacySubscription === "string") return legacySubscription;
  if (legacySubscription?.id) return legacySubscription.id;
  if (typeof parentSubscription === "string") return parentSubscription;
  if (parentSubscription?.id) return parentSubscription.id;
  return "";
}

export function checkoutSessionUserId(session) {
  const userId = session?.metadata?.supabaseUserId || session?.client_reference_id || "";
  return supabaseUserIdPattern.test(userId) ? userId : "";
}

export function subscriptionEntitlementStatus(subscription, fallbackStatus = "active") {
  const status = subscription?.status || fallbackStatus;
  return status === "active" && subscription?.cancel_at_period_end ? "canceling" : status;
}

// STRIPE_PRO_PRICE_ID may list several prices (comma-separated) so subscribers on a retired price keep syncing.
export function proPriceIds(value = process.env.STRIPE_PRO_PRICE_ID) {
  return String(value || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

export function subscriptionHasPrice(subscription, priceIds) {
  const ids = proPriceIds(priceIds);
  return Boolean(ids.length && subscription?.items?.data?.some((item) => ids.includes(item?.price?.id)));
}

function subscriptionPriceIds(subscription) {
  return (subscription?.items?.data ?? []).map((item) => item?.price?.id).filter(Boolean);
}

// Stripe will not retry a 200, so an ignored paid event must leave a log line the operator can find.
function ignoreNonProSubscription(event, subscription) {
  console.warn(
    "Stripe webhook ignored a subscription without a STRIPE_PRO_PRICE_ID price:",
    event.id,
    event.type,
    event.data?.object?.id || "",
    subscription?.id || "",
    subscriptionPriceIds(subscription).join(","),
  );
  return { ignored: "not_classloop_pro" };
}

export function checkoutSessionPaymentAccepted(session) {
  return session?.payment_status === "paid";
}

function proPriceId() {
  if (!process.env.STRIPE_PRO_PRICE_ID) {
    console.error("Stripe webhook cannot verify ClassLoop Pro purchases: STRIPE_PRO_PRICE_ID is not set. Stripe will retry.");
  }
  return requiredEnv("STRIPE_PRO_PRICE_ID");
}

function applySubscriptionUpdate(supabase, subscription, fallbackStatus = "active", fallbackUserId = "") {
  return applySubscriptionProfileUpdate(supabase, {
    customerId: String(subscription.customer || ""),
    userId: subscription.metadata?.supabaseUserId || fallbackUserId,
    tier: "pro",
    status: subscriptionEntitlementStatus(subscription, fallbackStatus),
    subscriptionId: subscription.id,
    currentPeriodEndIso: currentPeriodEnd(subscription),
  });
}

// Stripe delivers events out of order and retries them for days, so apply the current subscription, not the snapshot.
async function currentSubscription(stripe, snapshot) {
  try {
    return await stripe.subscriptions.retrieve(snapshot.id);
  } catch (error) {
    if (error?.code === "resource_missing") return { ...snapshot, status: "canceled" };
    throw error;
  }
}

// A Payment Link customer that never reached a profile matches nothing; say so instead of answering 200 silently.
function warnIfUnmatched(event, subscription, { matched }) {
  if (!matched) console.warn("Stripe webhook matched no ClassLoop profile:", event.id, event.type, subscription.id);
}

async function handleStripeEvent(event, { stripe, supabase }) {
  // Delayed methods (ACH, SEPA, Bacs) complete checkout unpaid, then send async_payment_succeeded once the money settles.
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = event.data.object;
    // A trial or 100%-off first invoice completes with no_payment_required. Link the customer anyway so later
    // invoices match this profile; the subscription status, not this session, decides whether Pro unlocks.
    if (!checkoutSessionPaymentAccepted(session) && session.payment_status !== "no_payment_required") {
      return { ignored: "payment_not_accepted" };
    }
    if (session.mode !== "subscription" || !session.subscription) return { ignored: "not_a_subscription" };
    const priceId = proPriceId();
    const subscription =
      typeof session.subscription === "string" ? await stripe.subscriptions.retrieve(session.subscription) : session.subscription;
    if (!subscriptionHasPrice(subscription, priceId)) return ignoreNonProSubscription(event, subscription);
    const { matched } = await applySubscriptionUpdate(supabase, subscription, "active", checkoutSessionUserId(session));
    if (!matched) {
      console.error("Stripe webhook could not match a ClassLoop checkout to a profile:", event.id, session.id);
      throw httpError(500, "No ClassLoop profile matched this checkout.");
    }
    return {};
  }

  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const priceId = proPriceId();
    const subscription = await currentSubscription(stripe, event.data.object);
    if (!subscriptionHasPrice(subscription, priceId)) return ignoreNonProSubscription(event, subscription);
    warnIfUnmatched(event, subscription, await applySubscriptionUpdate(supabase, subscription, "canceled"));
    return {};
  }

  if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    const subscriptionId = subscriptionIdFromInvoice(event.data.object);
    if (!subscriptionId) return {};
    const priceId = proPriceId();
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    if (!subscriptionHasPrice(subscription, priceId)) return ignoreNonProSubscription(event, subscription);
    warnIfUnmatched(
      event,
      subscription,
      await applySubscriptionUpdate(supabase, subscription, event.type === "invoice.paid" ? "active" : "past_due"),
    );
  }
  return {};
}

export function createWebhookHandler({ stripe, supabase } = {}) {
  return async function stripeWebhookHandler(request, response) {
    let event;
    try {
      assertIpRateLimit(request, response, WEBHOOK_RATE_LIMIT);
      if (request.method !== "POST") return methodNotAllowed(response, ["POST"]);
      const stripeClient = stripe || createStripeClient();
      const signature = request.headers["stripe-signature"];
      if (!signature) throw httpError(400, "Invalid Stripe webhook.");
      const rawBody = await readRawBody(request, {
        maxBytes: maxWebhookBodyBytes,
        name: "Stripe webhook payload",
      });
      try {
        event = stripeClient.webhooks.constructEvent(rawBody, signature, requiredEnv("STRIPE_WEBHOOK_SECRET"));
      } catch (error) {
        const statusCode = error.statusCode || 400;
        const message = error.statusCode ? error.message : "Invalid Stripe webhook.";
        return json(response, statusCode, { error: message });
      }
      const result = await handleStripeEvent(event, { stripe: stripeClient, supabase: supabase || getSupabaseAdmin() });
      return json(response, 200, { received: true, ...result });
    } catch (error) {
      const exposed = error?.expose === true;
      const statusCode = exposed ? error.statusCode : 500;
      // A verified event that fails to apply answers 5xx so Stripe retries it; log ids only, never the payload.
      if (statusCode >= 500) {
        console.error("Stripe webhook processing failed:", event?.id || "unverified", event?.type || "", error?.message || error);
      }
      return json(response, statusCode, { error: exposed ? error.message : "Stripe webhook processing failed." });
    }
  };
}

export default createWebhookHandler();
