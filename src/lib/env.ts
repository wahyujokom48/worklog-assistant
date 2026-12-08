// Runtime-safe environment variable reader (Netlify Functions + Node.js tests)

declare global {
  // eslint-disable-next-line no-var
  var Netlify:
    | {
        env: {
          get(key: string): string | undefined;
        };
      }
    | undefined;
}

export function getEnv(key: string, fallback = ""): string {
  try {
    if (typeof globalThis.Netlify !== "undefined" && globalThis.Netlify?.env) {
      const val = globalThis.Netlify.env.get(key);
      if (val !== undefined && val !== null && val !== "") {
        return val.trim();
      }
    }
  } catch {
    // Ignore when running outside Netlify runtime
  }
  const procVal = process.env[key];
  if (procVal !== undefined && procVal !== "") {
    return procVal.trim();
  }
  return fallback;
}

export function getTimezone(): string {
  return getEnv("TIMEZONE", "Asia/Jakarta");
}

export function getDashboardUrl(): string {
  const explicit = getEnv("DASHBOARD_URL");
  if (explicit) return explicit.replace(/\/+$/, "");
  const netlifyUrl = getEnv("URL") || getEnv("DEPLOY_PRIME_URL");
  if (netlifyUrl) return netlifyUrl.replace(/\/+$/, "");
  return "http://localhost:8888";
}
