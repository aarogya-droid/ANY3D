import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  SIGNUPS: RateLimit;
  OAUTH_PROVIDER: OAuthHelpers;
  /** Only when we run on the person's own computer: writes a print file to their folder and says where. */
  saveFile?: (file: { name: string; bytes: Uint8Array }) => string;
}

/** Who is calling: a random ID made on the Continue page. */
export interface Props { person: string }
