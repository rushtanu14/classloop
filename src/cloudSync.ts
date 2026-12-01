export type CloudAuthState =
  | { status: "signed_out" }
  | { status: "signed_in"; email: string; accessToken: string; expiresAt?: number }
  | { status: "expired"; email: string; accessToken: string; expiresAt?: number };

export type CloudSessionLike = {
  access_token?: string | null;
  expires_at?: number | null;
  user?: {
    email?: string | null;
  } | null;
} | null;

export function cloudAuthStateFromSession(session: CloudSessionLike, nowMs = Date.now()): CloudAuthState {
  if (!session?.access_token) return { status: "signed_out" };
  const email = session.user?.email ?? "";
  const expiresAt = typeof session.expires_at === "number" ? session.expires_at : undefined;
  if (expiresAt && expiresAt * 1000 <= nowMs) {
    return { status: "expired", email, accessToken: session.access_token, expiresAt };
  }
  return { status: "signed_in", email, accessToken: session.access_token, expiresAt };
}
