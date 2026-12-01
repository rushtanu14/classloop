import checkout from "../server/backend/api/billing/checkout.js";
import portal from "../server/backend/api/billing/portal.js";
import webhook from "../server/backend/api/billing/webhook.js";
import cloudState from "../server/backend/api/cloud-state.js";
import configHandler from "../server/backend/api/config.js";
import emailRecaps from "../server/backend/api/email/send-recaps.js";
import feedback from "../server/backend/api/feedback.js";
import {
  filestackFinalizeHandler,
  filestackRemoveHandler,
  filestackUploadSessionHandler,
} from "../server/backend/api/file-uploads.js";
import freeResources from "../server/backend/api/free-resources.js";
import integrationsStatus from "../server/backend/api/integrations/status.js";
import profile from "../server/backend/api/profile.js";
import supabaseKeepalive from "../server/backend/api/ops/supabase-keepalive.js";
import { json } from "../server/backend/api/_shared.js";

export const config = {
  api: {
    bodyParser: false,
  },
};

const handlers = new Map([
  ["billing/checkout", checkout],
  ["billing/portal", portal],
  ["billing/webhook", webhook],
  ["cloud-state", cloudState],
  ["config", configHandler],
  ["email/send-recaps", emailRecaps],
  ["feedback", feedback],
  ["file-uploads/finalize", filestackFinalizeHandler],
  ["file-uploads/remove", filestackRemoveHandler],
  ["file-uploads/session", filestackUploadSessionHandler],
  ["free-resources", freeResources],
  ["integrations/status", integrationsStatus],
  ["ops/supabase-keepalive", supabaseKeepalive],
  ["profile", profile],
]);

function routeFromRequest(request) {
  const queryRoute = request.query?.route;
  const fromQuery = Array.isArray(queryRoute) ? queryRoute.join("/") : queryRoute;
  if (fromQuery) return String(fromQuery).replace(/^\/+|\/+$/g, "");

  const requestUrl = new URL(request.url || "/api/index", `https://${request.headers.host || "classloop.local"}`);
  return requestUrl.pathname.replace(/^\/api\/?/, "").replace(/^\/+|\/+$/g, "");
}

export default function handler(request, response) {
  const route = routeFromRequest(request);
  const routeHandler = handlers.get(route);
  if (!routeHandler) {
    return json(response, 404, { error: "API route not found." });
  }
  return routeHandler(request, response);
}
