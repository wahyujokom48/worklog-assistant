import crypto from "node:crypto";
import { getEnv } from "./env.js";

const COOKIE_NAME = "worklog_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

function getSecret(): string {
  return (
    getEnv("SESSION_SECRET") ||
    getEnv("DASHBOARD_PASSWORD") ||
    "worklog-dev-fallback-secret"
  );
}

export function isAuthEnabled(): boolean {
  return Boolean(getEnv("DASHBOARD_PASSWORD"));
}

export function verifyPassword(input: string): boolean {
  const expected = getEnv("DASHBOARD_PASSWORD");
  if (!expected) return true;
  const a = Buffer.from(input || "", "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac("sha256", getSecret())
    .update(payloadB64)
    .digest("base64url");
}

export function createSessionToken(): string {
  const payload = JSON.stringify({
    auth: true,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  });
  const payloadB64 = Buffer.from(payload, "utf8").toString("base64url");
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token: string | undefined): boolean {
  if (!isAuthEnabled()) return true;
  if (!token || !token.includes(".")) return false;
  const [payloadB64, sig] = token.split(".");
  if (!payloadB64 || !sig) return false;
  const expectedSig = signPayload(payloadB64);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as { auth?: boolean; exp?: number };
    return parsed.auth === true && typeof parsed.exp === "number" && parsed.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function parseCookie(req: Request, name = COOKIE_NAME): string | undefined {
  const cookieHeader = req.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export function isRequestAuthenticated(req: Request): boolean {
  if (!isAuthEnabled()) return true;
  const token = parseCookie(req, COOKIE_NAME);
  return verifySessionToken(token);
}

export function makeSessionCookieHeader(token: string, req: Request): string {
  const isHttps = req.url.startsWith("https://");
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

export function makeClearCookieHeader(req: Request): string {
  const isHttps = req.url.startsWith("https://");
  const parts = [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}
