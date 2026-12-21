import type { Db } from './db';

/** The Worker's bindings as Cloudflare gives them. */
export interface RawEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  /** base64 of 32 random bytes; encrypts the Microsoft client secret, the SES key, the Turnstile key and the break-glass TOTP secret. Made by `npm run setup`. */
  ENCRYPTION_KEY: string;
  /** First run only: a password for the break-glass account, used once to create it when none exists. At least 16 letters or digits. Safe to remove afterwards. */
  INITIAL_BREAKGLASS_PASSWORD?: string;
  /** First run only: the break-glass username (default break-glass). */
  INITIAL_BREAKGLASS_USERNAME?: string;
  /** Tests only: where Microsoft sign-in is. Default https://login.microsoftonline.com */
  OIDC_AUTHORITY_BASE?: string;
  /** Tests only: where SES is. Default https://email.<region>.amazonaws.com */
  SES_ENDPOINT?: string;
  /** Tests only: where Microsoft Graph is. Default https://graph.microsoft.com */
  GRAPH_BASE?: string;
  /** Tests only: where Turnstile's siteverify is. Default https://challenges.cloudflare.com/turnstile/v0/siteverify */
  TURNSTILE_VERIFY_URL?: string;
}

/** What the rest of the code sees: the same, with the database replaced by Sessions API sessions (see src/db.ts). */
export interface Env extends Omit<RawEnv, 'DB'> {
  DB: Db;
  AUTHDB: Db;
}
