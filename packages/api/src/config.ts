// Runtime configuration read from the environment. NAS paths are the defaults;
// docker-compose.override.yml / .env remap them to ./data/* for Mac dev.

export interface ApiConfig {
  /** Where uploaded PDFs are stored, keyed by their sha256. */
  pdfStorePath: string;
  /** Session cookie name. */
  cookieName: string;
  /** Session lifetime in seconds. */
  sessionTtlSeconds: number;
  /** Whether the session cookie carries the Secure attribute. */
  cookieSecure: boolean;
  /** TOTP issuer label shown in authenticator apps. */
  totpIssuer: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return {
    pdfStorePath: env.PDF_STORE_PATH ?? "./data/statements",
    cookieName: env.SESSION_COOKIE_NAME ?? "fin_session",
    sessionTtlSeconds: Number(env.SESSION_TTL_SECONDS ?? 60 * 60 * 24 * 14), // 14 days
    // Secure by default; set COOKIE_SECURE=false only for plain-http local dev.
    cookieSecure: env.COOKIE_SECURE !== "false",
    totpIssuer: env.TOTP_ISSUER ?? "FinanceApp",
  };
}
