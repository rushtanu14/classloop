import { strict as assert } from "node:assert";
import {
  applySubscriptionProfileUpdate,
  currentPeriodEnd,
  planTierForSubscriptionStatus,
  subscriptionProfilePayload,
} from "../server/backend/api/billing/entitlements.js";
import { stripeApiVersion } from "../server/backend/api/billing/stripe-client.js";
import { checkoutReturnUrls, createCheckoutHandler, embeddedCheckoutReturnUrl } from "../server/backend/api/billing/checkout.js";
import {
  checkoutSessionPaymentAccepted,
  checkoutSessionUserId,
  createWebhookHandler,
  subscriptionEntitlementStatus,
  subscriptionHasPrice,
  subscriptionIdFromInvoice,
} from "../server/backend/api/billing/webhook.js";
import {
  applyManualProGrantToRow,
  isManualProCustomerId,
  manualProCustomerId,
  manualProProfileColumns,
} from "../server/backend/api/billing/manual-pro.js";
import { billingProfileFromRow, profilePatchColumns, profileSelectColumns } from "../server/backend/api/profile.js";
import { isPaidPlan } from "../.test-build/src/cloud.js";

// The owner grant list is a server env var read per call; nothing is granted while it is unset.
assert.equal(manualProCustomerId("owner@classloop.test"), "", "An unset CLASSLOOP_MANUAL_PRO_EMAILS grants nobody");
process.env.CLASSLOOP_MANUAL_PRO_EMAILS = " Owner@classloop.test , other-owner@classloop.test";
assert.equal(manualProCustomerId("other-owner@classloop.test"), "manual_pro_other_owner_classloop_test");
process.env.CLASSLOOP_MANUAL_PRO_EMAILS = "owner@classloop.test";
process.env.CLASSLOOP_BILLING = "on";

// Evaluates the PostgREST or-filter shapes the billing code sends (col.is.null, col.eq.x, col.not.in.(a,b)).
function rowMatchesOr(row, expression) {
  return expression.split(/,(?![^(]*\))/).some((condition) => {
    const [column, operator, ...rest] = condition.split(".");
    if (operator === "is") return row[column] == null;
    if (operator === "eq") return String(row[column] ?? "") === rest.join(".");
    if (operator === "not" && rest[0] === "in") return !rest.slice(1).join(".").slice(1, -1).split(",").includes(row[column]);
    throw new Error(`fakeSupabase cannot evaluate ${condition}`);
  });
}

// With rows, updates apply only to rows every filter matches, like the real database; without rows, matchedRows is returned.
function fakeSupabase({ matchedRows = 1, error = null, rows } = {}) {
  const calls = [];
  return {
    calls,
    rows,
    from(table) {
      return {
        update(payload) {
          const call = { table, payload, filters: [] };
          calls.push(call);
          const builder = {
            eq(column, value) {
              call.filters.push(["eq", column, value]);
              call.column ??= column;
              call.value ??= value;
              return builder;
            },
            or(expression) {
              call.filters.push(["or", expression]);
              return builder;
            },
            async select(columns) {
              call.select = columns;
              if (error) return { data: null, error };
              if (rows) {
                const matched = rows.filter((row) =>
                  call.filters.every(([kind, column, value]) => (kind === "eq" ? row[column] === value : rowMatchesOr(row, column))),
                );
                for (const row of matched) Object.assign(row, payload);
                return { data: matched.map((row) => ({ id: row.id })), error: null };
              }
              return { data: Array.from({ length: matchedRows }, (_, index) => ({ id: `profile-${index}` })), error: null };
            },
          };
          return builder;
        },
      };
    },
  };
}

// The test build has no VITE_CLASSLOOP_BILLING, so it runs with paid plans off: every account gets every feature.
assert.equal(isPaidPlan({ tier: "free", status: "not_configured" }), true, "With billing off a Free account gets every Pro feature");
assert.equal(isPaidPlan(null), true, "With billing off even a missing profile is not limited");
assert.equal(isPaidPlan({ tier: "free", status: "not_configured" }, true), false, "Free accounts should not have Pro access");
assert.equal(
  isPaidPlan({ tier: "pro", status: "active" }, true),
  false,
  "Local Pro state without a Stripe customer must not unlock paid features",
);
assert.equal(
  isPaidPlan({ tier: "pro", status: "active", customerId: "cus_verified" }, true),
  true,
  "Active Pro subscriptions with a Stripe customer should unlock paid features",
);
assert.equal(
  isPaidPlan({ tier: "pro", status: "trialing", customerId: "cus_trial" }, true),
  false,
  "Trialing subscriptions should not unlock paid features before payment is accepted",
);
assert.equal(isPaidPlan({ tier: "pro", status: "past_due" }, true), false, "Past-due Pro subscriptions should not unlock paid features");
assert.equal(isPaidPlan({ tier: "pro", status: "canceled" }, true), false, "Canceled Pro subscriptions should not unlock paid features");
assert.equal(isPaidPlan({ tier: "pro", status: "unpaid" }, true), false, "Unpaid Pro subscriptions should not unlock paid features");
assert.equal(isPaidPlan({ tier: "pro", status: "paused" }, true), false, "Paused Pro subscriptions should not unlock paid features");

assert.equal(planTierForSubscriptionStatus("pro", "active"), "pro");
assert.equal(
  planTierForSubscriptionStatus("pro", "canceling"),
  "pro",
  "A scheduled cancellation should retain Pro through the paid-through date",
);
assert.equal(planTierForSubscriptionStatus("pro", "trialing"), "free");
assert.equal(planTierForSubscriptionStatus("pro", "past_due"), "free");
assert.equal(planTierForSubscriptionStatus("pro", "canceled"), "free");
assert.equal(planTierForSubscriptionStatus("pro", "unpaid"), "free");
assert.equal(planTierForSubscriptionStatus("pro", "incomplete_expired"), "free");

assert.equal(
  currentPeriodEnd({ current_period_end: 1_778_544_000 }),
  "2026-05-12T00:00:00.000Z",
  "Stripe subscription period seconds should be stored as ISO time",
);
assert.equal(
  currentPeriodEnd({ items: { data: [{ current_period_end: 1_778_544_000 }] } }),
  "2026-05-12T00:00:00.000Z",
  "Stripe API 2025-03-31+ subscriptions carry the period end on their items",
);
assert.equal(currentPeriodEnd({}), null, "missing Stripe subscription period should stay null");
assert.equal(stripeApiVersion, "2026-04-22.dahlia", "Stripe SDK should use the current pinned API version");
assert.equal(subscriptionIdFromInvoice({ subscription: "sub_legacy" }), "sub_legacy", "legacy invoice subscription ids should be supported");
assert.equal(
  subscriptionEntitlementStatus({ status: "active", cancel_at_period_end: true }),
  "canceling",
  "Stripe scheduled cancellations should be preserved instead of flattened to active",
);
assert.equal(
  subscriptionEntitlementStatus({ status: "canceled", cancel_at_period_end: false }),
  "canceled",
  "Ended subscriptions should revoke Pro",
);
assert.equal(
  subscriptionIdFromInvoice({ parent: { subscription_details: { subscription: "sub_parent" } } }),
  "sub_parent",
  "latest invoice parent subscription ids should be supported",
);
assert.deepEqual(
  checkoutReturnUrls("https://classloop-followup.vercel.app"),
  {
    success_url: "https://classloop-followup.vercel.app/#/billing?billing=success",
    cancel_url: "https://classloop-followup.vercel.app/#/billing?billing=canceled",
  },
  "Stripe Checkout must return users to the billing verifier, not directly grant Pro on the dashboard",
);
assert.equal(
  embeddedCheckoutReturnUrl("https://classloop-followup.vercel.app"),
  "https://classloop-followup.vercel.app/#/checkout?billing=success",
  "Hidden checkout verifier route should still resolve to the billing success flow",
);
const paymentLinkUserId = "00000000-0000-4000-8000-000000000123";
const metadataUserId = "00000000-0000-4000-8000-000000000456";
assert.equal(
  checkoutSessionUserId({ client_reference_id: paymentLinkUserId }),
  paymentLinkUserId,
  "Stripe Payment Link checkout sessions should map client_reference_id to the Supabase profile",
);
assert.equal(
  checkoutSessionUserId({
    client_reference_id: paymentLinkUserId,
    metadata: { supabaseUserId: metadataUserId },
  }),
  metadataUserId,
  "Explicit Checkout metadata should win over Payment Link client_reference_id",
);
assert.equal(
  checkoutSessionUserId({ client_reference_id: "not-a-supabase-user-id" }),
  "",
  "Non-UUID references must not reach the profiles query",
);
assert.equal(subscriptionHasPrice({ items: { data: [{ price: { id: "price_pro" } }] } }, "price_pro"), true);
assert.equal(subscriptionHasPrice({ items: { data: [{ price: { id: "price_other" } }] } }, "price_pro"), false);
assert.equal(subscriptionHasPrice({ items: { data: [{ price: { id: "price_pro" } }] } }, ""), false);
assert.equal(
  subscriptionHasPrice({ items: { data: [{ price: { id: "price_retired" } }] } }, "price_new, price_retired"),
  true,
  "a comma-separated STRIPE_PRO_PRICE_ID keeps retired prices in sync",
);
assert.equal(subscriptionHasPrice({ items: { data: [{ price: { id: "price_new, price_retired" } }] } }, "price_new, price_retired"), false);
assert.equal(checkoutSessionPaymentAccepted({ payment_status: "paid" }), true, "paid Checkout sessions may update entitlements");
assert.equal(
  checkoutSessionPaymentAccepted({ payment_status: "no_payment_required" }),
  false,
  "Checkout sessions with no accepted payment must not update entitlements",
);
assert.equal(
  checkoutSessionPaymentAccepted({ payment_status: "unpaid" }),
  false,
  "unpaid Checkout sessions must not update Pro entitlements",
);

const activePayload = subscriptionProfilePayload({
  customerId: "cus_active",
  tier: "pro",
  status: "active",
  subscriptionId: "sub_active",
  currentPeriodEndIso: "2026-06-12T00:00:00.000Z",
  updatedAt: "2026-05-12T12:00:00.000Z",
});
assert.deepEqual(activePayload, {
  stripe_customer_id: "cus_active",
  subscription_id: "sub_active",
  plan_tier: "pro",
  subscription_status: "active",
  current_period_end: "2026-06-12T00:00:00.000Z",
  updated_at: "2026-05-12T12:00:00.000Z",
});

const canceledPayload = subscriptionProfilePayload({
  customerId: "cus_canceled",
  tier: "pro",
  status: "canceled",
  subscriptionId: "sub_canceled",
  currentPeriodEndIso: "2026-06-12T00:00:00.000Z",
  updatedAt: "2026-05-12T12:00:00.000Z",
});
assert.equal(canceledPayload.plan_tier, "free", "Webhook cancellation should downgrade backend-owned entitlement to Free");
assert.equal(canceledPayload.subscription_status, "canceled");

const userTargetSupabase = fakeSupabase();
const userTargetResult = await applySubscriptionProfileUpdate(userTargetSupabase, {
  customerId: "cus_user",
  userId: "supabase-user-1",
  tier: "pro",
  status: "active",
  subscriptionId: "sub_active",
  currentPeriodEndIso: "2026-06-12T00:00:00.000Z",
  updatedAt: "2026-05-12T12:00:00.000Z",
});
assert.equal(userTargetSupabase.calls[0].table, "classloop_profiles");
assert.equal(userTargetSupabase.calls[0].column, "id", "checkout webhook should update entitlement by Supabase user id when metadata exists");
assert.equal(userTargetSupabase.calls[0].value, "supabase-user-1");
assert.equal(userTargetSupabase.calls[0].payload.plan_tier, "pro");
assert.equal(userTargetResult.matched, 1, "the update must report how many profiles it changed");
assert.equal(userTargetSupabase.calls[0].select, "id");
assert.deepEqual(
  userTargetSupabase.calls[0].filters.find(([kind]) => kind === "or"),
  ["or", "stripe_customer_id.is.null,stripe_customer_id.eq.cus_user,subscription_status.not.in.(active,canceling)"],
  "a payer-supplied user id must not take over a profile another customer pays for",
);

const customerTargetSupabase = fakeSupabase();
await applySubscriptionProfileUpdate(customerTargetSupabase, {
  customerId: "cus_existing",
  tier: "pro",
  status: "canceled",
  subscriptionId: "sub_existing",
  currentPeriodEndIso: null,
  updatedAt: "2026-05-12T12:00:00.000Z",
});
assert.equal(customerTargetSupabase.calls[0].column, "stripe_customer_id", "subscription update without user metadata should target the Stripe customer");
assert.equal(customerTargetSupabase.calls[0].value, "cus_existing");
assert.equal(customerTargetSupabase.calls[0].payload.plan_tier, "free");
assert.equal(
  customerTargetSupabase.calls[0].filters.some(([kind, expression]) => kind === "or" && expression.includes("stripe_customer_id")),
  false,
  "customer-targeted updates come from Stripe itself and need no takeover guard",
);
assert.deepEqual(
  customerTargetSupabase.calls[0].filters.find(([kind]) => kind === "or"),
  ["or", "subscription_id.is.null,subscription_id.eq.sub_existing,subscription_status.not.in.(active,canceling)"],
  "a downgrade only applies to the profile's own subscription, or a profile that is not paying",
);
assert.equal(
  userTargetSupabase.calls[0].filters.filter(([kind]) => kind === "or").length,
  1,
  "a paid status needs no subscription guard, so a newer subscription can replace an older one",
);
const unmatchedResult = await applySubscriptionProfileUpdate(fakeSupabase({ matchedRows: 0 }), {
  customerId: "cus_missing",
  tier: "pro",
  status: "active",
});
assert.equal(unmatchedResult.matched, 0, "zero matched profiles must be visible to the webhook");

const maliciousPatch = profilePatchColumns({
  role: "teacher",
  noTrainingOnStudentData: false,
  plan_tier: "pro",
  subscription_status: "active",
  stripe_customer_id: "cus_attacker",
  billingProfile: { tier: "pro", status: "active" },
});
assert.deepEqual(
  maliciousPatch,
  { no_training_on_student_data: false },
  "Profile PATCH must ignore client-submitted paid entitlement fields",
);

const invalidProfilePatch = profilePatchColumns({
  role: "owner",
  no_training_on_student_data: false,
  planTier: "pro",
  subscriptionId: "sub_attacker",
  currentPeriodEnd: "2026-06-12T00:00:00.000Z",
});
assert.deepEqual(
  invalidProfilePatch,
  {},
  "Profile PATCH must ignore invalid roles, snake-case privacy tampering, and camelCase paid entitlement fields",
);

const profile = billingProfileFromRow({
  plan_tier: "pro",
  subscription_status: "active",
  stripe_customer_id: "cus_profile",
  current_period_end: "2026-06-12T00:00:00.000Z",
});
assert.deepEqual(profile, {
  tier: "pro",
  status: "active",
  customerId: "cus_profile",
  currentPeriodEnd: "2026-06-12T00:00:00.000Z",
});

assert.equal(manualProCustomerId("owner@classloop.test"), "manual_pro_owner_classloop_test");
assert.equal(isManualProCustomerId("manual_pro_owner_classloop_test"), true, "Manual Pro ids should be distinguishable from Stripe ids");
assert.deepEqual(manualProProfileColumns("teacher@classloop.test"), {}, "Non-owner emails should not get manual Pro columns");
assert.match(
  profileSelectColumns,
  /subscription_id/,
  "Profile reads must include subscription_id so a real owner subscription can take precedence over the manual grant.",
);
assert.deepEqual(
  applyManualProGrantToRow({
    email: "owner@classloop.test",
    plan_tier: "free",
    subscription_status: "not_configured",
  }),
  {
    email: "owner@classloop.test",
    plan_tier: "pro",
    subscription_status: "active",
    stripe_customer_id: "manual_pro_owner_classloop_test",
    subscription_id: "manual_pro_owner_grant",
    current_period_end: null,
  },
  "Profile rows for Rushil's email should be upgraded by the trusted server helper",
);
assert.deepEqual(
  billingProfileFromRow({
    email: "owner@classloop.test",
    plan_tier: "free",
    subscription_status: "not_configured",
  }),
  {
    tier: "pro",
    status: "active",
    customerId: "manual_pro_owner_classloop_test",
    currentPeriodEnd: undefined,
  },
  "Hosted profile responses should expose manual Pro for Rushil's email",
);

// Webhook flow: run the real handler with stubbed Stripe and Supabase clients.
function webhookRequest({ signature = "t=1,v1=test", body = "{}" } = {}) {
  return {
    method: "POST",
    headers: {
      host: "classloop.test",
      "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
      ...(signature ? { "stripe-signature": signature } : {}),
    },
    body,
  };
}

function webhookResponse() {
  return {
    statusCode: 200,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    end(payload = "") {
      this.body = String(payload);
      return this;
    },
    json() {
      return this.body ? JSON.parse(this.body) : {};
    },
  };
}

function fakeStripe({ event, subscriptions = {}, verify = true } = {}) {
  return {
    webhooks: {
      constructEvent(rawBody, signature, secret) {
        assert.equal(secret, "test-webhook-secret");
        if (!verify) throw new Error("No signatures found matching the expected signature for payload.");
        return event;
      },
    },
    subscriptions: {
      async retrieve(id) {
        if (!(id in subscriptions)) throw Object.assign(new Error(`No such subscription: '${id}'`), { code: "resource_missing" });
        return subscriptions[id];
      },
    },
  };
}

function proSubscription(overrides = {}) {
  return {
    id: "sub_pro",
    customer: "cus_pro",
    status: "active",
    cancel_at_period_end: false,
    metadata: {},
    items: { data: [{ price: { id: "price_pro" }, current_period_end: 1_778_544_000 }] },
    ...overrides,
  };
}

function checkoutEvent(sessionOverrides = {}) {
  return {
    id: "evt_checkout",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test",
        mode: "subscription",
        payment_status: "paid",
        subscription: "sub_pro",
        customer: "cus_pro",
        client_reference_id: paymentLinkUserId,
        ...sessionOverrides,
      },
    },
  };
}

async function runWebhook({ event, subscriptions = { sub_pro: proSubscription() }, verify, supabase = fakeSupabase(), request } = {}) {
  const response = webhookResponse();
  await createWebhookHandler({ stripe: fakeStripe({ event, subscriptions, verify }), supabase })(request ?? webhookRequest(), response);
  return { response, supabase };
}

const preservedWebhookEnv = {
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  STRIPE_PRO_PRICE_ID: process.env.STRIPE_PRO_PRICE_ID,
  CLASSLOOP_PUBLIC_URL: process.env.CLASSLOOP_PUBLIC_URL,
};
const originalConsoleError = console.error;
const loggedErrors = [];
console.error = (...args) => loggedErrors.push(args.join(" "));
const originalConsoleWarn = console.warn;
const loggedWarnings = [];
console.warn = (...args) => loggedWarnings.push(args.join(" "));
process.env.STRIPE_WEBHOOK_SECRET = "test-webhook-secret";
process.env.STRIPE_PRO_PRICE_ID = "price_pro";
try {
  {
    const { response, supabase } = await runWebhook({ event: checkoutEvent(), request: webhookRequest({ signature: "" }) });
    assert.equal(response.statusCode, 400, "unsigned webhooks are rejected");
    assert.equal(supabase.calls.length, 0);
  }
  {
    const { response, supabase } = await runWebhook({ event: checkoutEvent(), verify: false });
    assert.equal(response.statusCode, 400, "bad signatures are rejected");
    assert.deepEqual(response.json(), { error: "Invalid Stripe webhook." });
    assert.equal(supabase.calls.length, 0, "bad signatures never reach the database");
  }
  {
    const { response, supabase } = await runWebhook({ event: checkoutEvent({ payment_status: "unpaid" }) });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().ignored, "payment_not_accepted");
    assert.equal(supabase.calls.length, 0);
  }
  {
    const { response, supabase } = await runWebhook({ event: checkoutEvent({ mode: "payment", subscription: null }) });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().ignored, "not_a_subscription", "one-time payments on the same Stripe account never grant Pro");
    assert.equal(supabase.calls.length, 0);
  }
  {
    const { response, supabase } = await runWebhook({
      event: checkoutEvent(),
      subscriptions: { sub_pro: proSubscription({ items: { data: [{ price: { id: "price_other_product" } }] } }) },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().ignored, "not_classloop_pro", "subscriptions to other prices never grant Pro");
    assert.equal(supabase.calls.length, 0);
    const warning = loggedWarnings.find((line) => line.includes("evt_checkout"));
    assert.ok(warning, "an ignored paid checkout is logged so the operator can see a price mismatch");
    assert.ok(warning.includes("cs_test") && warning.includes("sub_pro") && warning.includes("price_other_product"));
  }
  {
    process.env.STRIPE_PRO_PRICE_ID = "price_new,price_pro";
    const { response, supabase } = await runWebhook({
      event: { id: "evt_cancel_old_price", type: "customer.subscription.deleted", data: { object: proSubscription({ status: "canceled" }) } },
      subscriptions: { sub_pro: proSubscription({ status: "canceled" }) },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(supabase.calls.length, 1, "a cancel on a retired price still in the list downgrades the profile");
    assert.equal(supabase.calls[0].payload.subscription_status, "canceled");
    process.env.STRIPE_PRO_PRICE_ID = "price_pro";
  }
  {
    const { response, supabase } = await runWebhook({ event: checkoutEvent() });
    assert.equal(response.statusCode, 200);
    assert.equal(supabase.calls.length, 1);
    assert.equal(supabase.calls[0].column, "id");
    assert.equal(supabase.calls[0].value, paymentLinkUserId);
    assert.equal(supabase.calls[0].payload.plan_tier, "pro");
    assert.equal(supabase.calls[0].payload.current_period_end, "2026-05-12T00:00:00.000Z", "paid-through date comes from the item");
  }
  {
    loggedErrors.length = 0;
    const { response } = await runWebhook({ event: checkoutEvent(), supabase: fakeSupabase({ matchedRows: 0 }) });
    assert.equal(response.statusCode, 500, "an unmatched paid checkout must fail so Stripe retries it");
    assert.ok(loggedErrors.some((line) => line.includes("cs_test")), "the unmatched checkout is logged by id");
  }
  {
    delete process.env.STRIPE_PRO_PRICE_ID;
    loggedErrors.length = 0;
    const { response, supabase } = await runWebhook({ event: checkoutEvent() });
    assert.equal(response.statusCode, 503, "a missing price id must not silently ignore real purchases");
    assert.equal(supabase.calls.length, 0);
    assert.ok(loggedErrors.some((line) => line.includes("STRIPE_PRO_PRICE_ID")));
    process.env.STRIPE_PRO_PRICE_ID = "price_pro";
  }
  {
    const { response } = await runWebhook({
      event: checkoutEvent(),
      supabase: fakeSupabase({ error: Object.assign(new Error("connection reset"), { code: "08006" }) }),
    });
    assert.equal(response.statusCode, 500, "processing failures after verification are 500, not 'Invalid Stripe webhook'");
    assert.deepEqual(response.json(), { error: "Stripe webhook processing failed." });
  }
  {
    const staleUpdate = {
      id: "evt_stale",
      type: "customer.subscription.updated",
      data: { object: proSubscription({ status: "active" }) },
    };
    const { response, supabase } = await runWebhook({
      event: staleUpdate,
      subscriptions: { sub_pro: proSubscription({ status: "canceled" }) },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(supabase.calls[0].payload.plan_tier, "free", "a stale 'active' snapshot retried after cancellation must not restore Pro");
    assert.equal(supabase.calls[0].payload.subscription_status, "canceled");
  }
  {
    const { response, supabase } = await runWebhook({
      event: { id: "evt_gone", type: "customer.subscription.deleted", data: { object: proSubscription({ id: "sub_gone" }) } },
      subscriptions: {},
    });
    assert.equal(response.statusCode, 200);
    assert.equal(supabase.calls[0].payload.plan_tier, "free", "a subscription Stripe no longer has is treated as canceled");
  }
  {
    const { response } = await runWebhook({
      event: { id: "evt_unmapped", type: "customer.subscription.updated", data: { object: proSubscription() } },
      supabase: fakeSupabase({ matchedRows: 0 }),
    });
    assert.equal(response.statusCode, 200, "subscription events for not-yet-mapped customers must not cause retry storms");
  }
  {
    const { response, supabase } = await runWebhook({
      event: { id: "evt_invoice", type: "invoice.payment_failed", data: { object: { subscription: "sub_pro" } } },
      subscriptions: { sub_pro: proSubscription({ status: "past_due" }) },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(supabase.calls[0].payload.plan_tier, "free");
    assert.equal(supabase.calls[0].payload.subscription_status, "past_due");
  }
  {
    const { response, supabase } = await runWebhook({
      event: { id: "evt_other_invoice", type: "invoice.paid", data: { object: { subscription: "sub_other" } } },
      subscriptions: { sub_other: proSubscription({ id: "sub_other", items: { data: [{ price: { id: "price_other_product" } }] } }) },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(supabase.calls.length, 0, "invoices for other products never touch ClassLoop entitlements");
  }
  {
    // ACH/SEPA/Bacs: checkout completes unpaid, and Pro starts when the delayed payment settles.
    const { response, supabase } = await runWebhook({
      event: { ...checkoutEvent(), id: "evt_async_paid", type: "checkout.session.async_payment_succeeded" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(supabase.calls.length, 1, "a settled delayed payment grants Pro");
    assert.equal(supabase.calls[0].payload.plan_tier, "pro");
  }
  {
    loggedWarnings.length = 0;
    const { response } = await runWebhook({
      event: { id: "evt_orphan_invoice", type: "invoice.paid", data: { object: { subscription: "sub_pro" } } },
      supabase: fakeSupabase({ matchedRows: 0 }),
    });
    assert.equal(response.statusCode, 200);
    assert.ok(
      loggedWarnings.some((line) => line.includes("evt_orphan_invoice") && line.includes("sub_pro")),
      "a paid invoice that matches no profile is logged for the operator",
    );
  }
  {
    // A trial or 100%-off Payment Link checkout carries only client_reference_id; later invoices match by customer id alone.
    const rows = [{ id: paymentLinkUserId, stripe_customer_id: null, subscription_id: null, subscription_status: "not_configured", plan_tier: "free" }];
    const supabase = fakeSupabase({ rows });
    const { response } = await runWebhook({
      event: checkoutEvent({ payment_status: "no_payment_required" }),
      subscriptions: { sub_pro: proSubscription({ status: "trialing" }) },
      supabase,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(rows[0].stripe_customer_id, "cus_pro", "a no-payment checkout still links the Stripe customer to the profile");
    assert.equal(rows[0].plan_tier, "free", "a trial must not unlock Pro before any payment");
    await runWebhook({ event: { id: "evt_first_paid", type: "invoice.paid", data: { object: { subscription: "sub_pro" } } }, supabase });
    assert.equal(rows[0].plan_tier, "pro", "the first paid invoice after a trial grants Pro");
  }
  for (const metadata of [{}, { supabaseUserId: paymentLinkUserId }]) {
    // sub_A ended, the teacher resubscribed as sub_B on the same customer, then Stripe retried an event for sub_A.
    const rows = [{ id: paymentLinkUserId, stripe_customer_id: "cus_pro", subscription_id: "sub_B", subscription_status: "active", plan_tier: "pro" }];
    const supabase = fakeSupabase({ rows });
    const oldSubscription = proSubscription({ id: "sub_A", status: "canceled", metadata });
    for (const [type, object] of [
      ["customer.subscription.updated", oldSubscription],
      ["invoice.payment_failed", { subscription: "sub_A" }],
    ]) {
      const { response } = await runWebhook({ event: { id: `evt_old_${type}`, type, data: { object } }, subscriptions: { sub_A: oldSubscription }, supabase });
      assert.equal(response.statusCode, 200);
    }
    assert.deepEqual(
      [rows[0].plan_tier, rows[0].subscription_id],
      ["pro", "sub_B"],
      "a late event for an old subscription must not downgrade a profile paying for a newer one",
    );
    await runWebhook({
      event: { id: "evt_new_cancel", type: "customer.subscription.deleted", data: { object: proSubscription({ id: "sub_B", metadata }) } },
      subscriptions: { sub_B: proSubscription({ id: "sub_B", status: "canceled", metadata }) },
      supabase,
    });
    assert.equal(rows[0].plan_tier, "free", "the profile's own subscription still downgrades it");
  }

  // Checkout fallback: run the real handler with stubbed auth, Supabase, and Stripe.
  async function runCheckout({ profile = {}, headers = {} } = {}) {
    const user = { id: paymentLinkUserId, email: "teacher@classloop.test" };
    const row = { id: user.id, email: user.email, plan_tier: "free", subscription_status: "not_configured", ...profile };
    const supabase = {
      from() {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
          update: (payload) => ({ eq: async () => (Object.assign(row, payload), { error: null }) }),
        };
      },
    };
    const created = [];
    const stripe = {
      customers: { create: async () => ({ id: "cus_new" }) },
      checkout: { sessions: { create: async (args) => (created.push(args), { url: "https://checkout.stripe.test/session" }) } },
    };
    const request = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
        ...headers,
      },
      body: JSON.stringify({ tier: "pro" }),
    };
    const response = webhookResponse();
    await createCheckoutHandler({ authenticate: async () => ({ supabase, user }), stripe })(request, response);
    return { response, created };
  }
  process.env.CLASSLOOP_PUBLIC_URL = "https://classloop.test/";
  {
    delete process.env.CLASSLOOP_BILLING;
    const { response, created } = await runCheckout();
    assert.equal(response.statusCode, 404, "with billing off checkout is closed so nobody can be charged");
    assert.match(response.body, /Paid plans are turned off/);
    assert.equal(created.length, 0);
    process.env.CLASSLOOP_BILLING = "on";
  }
  {
    const { response, created } = await runCheckout({ profile: { subscription_status: "canceling", plan_tier: "pro" } });
    assert.equal(response.statusCode, 409, "a profile still paid through a canceling subscription cannot buy a second one");
    assert.equal(created.length, 0);
  }
  {
    process.env.STRIPE_PRO_PRICE_ID = "price_new,price_old";
    const { response, created } = await runCheckout();
    assert.equal(response.statusCode, 200);
    assert.equal(created[0].line_items[0].price, "price_new", "checkout sells the first price in a comma-separated list");
    assert.equal(created[0].success_url, "https://classloop.test/#/billing?billing=success", "return URLs come from CLASSLOOP_PUBLIC_URL");
    assert.equal(created[0].customer, "cus_new");
    process.env.STRIPE_PRO_PRICE_ID = "price_pro";
  }
  {
    delete process.env.CLASSLOOP_PUBLIC_URL;
    const { response, created } = await runCheckout({ headers: { "x-forwarded-host": "evil.test", host: "evil.test" } });
    assert.equal(response.statusCode, 503, "without CLASSLOOP_PUBLIC_URL checkout refuses rather than trusting the request host");
    assert.equal(created.length, 0);
  }
} finally {
  console.error = originalConsoleError;
  console.warn = originalConsoleWarn;
  for (const [key, value] of Object.entries(preservedWebhookEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
