import { readEnvBoolean, readEnvInteger, readEnvString, ConfigError, type Env } from '../config-env.js';
import { BexioHttpError, BexioTokenError, describeUrl, parseRetryAfterMs, REASON_STATUSES, requestIdFrom, SecretRedactor, UpstreamRedirectError, vendorReason } from '../errors.js';
import { USER_AGENT } from '../version.js';

export { BexioTokenError };

/**
 * How the client gets its access token: bexio's OAuth 2.0 / OpenID Connect
 * authorization code flow (https://docs.bexio.com, "Authentication"). A person
 * in the company connects bexio to the app once (with `offline_access`); the
 * host keeps the refresh token from that. The client exchanges the refresh
 * token, with the app's client id and secret in the form body, at
 * auth.bexio.com for an access token. bexio hands out a new refresh token at
 * every renewal and the docs ask apps to use the new one, so the client gives
 * it to the host at once (`onRefreshToken`). The offline session closes when
 * it is not renewed within a year.
 *
 * A token belongs to one bexio company: the company the person signed in to
 * when connecting. No request names a company, and no tool input can choose
 * another one.
 */
export interface BexioClientOptions {
  /** The app's client id. When omitted, read from BEXIO_CLIENT_ID. */
  clientId?: string;
  /** The app's client secret. A secret. When omitted, read from BEXIO_CLIENT_SECRET. */
  clientSecret?: string;
  /** The refresh token the connection gave. A secret. When omitted, read from BEXIO_REFRESH_TOKEN. */
  refreshToken?: string;
  /**
   * Called when the token endpoint answers with a refresh token that differs
   * from the one in use. The client uses the new one from then on; a host that
   * stores tokens must save it here.
   */
  onRefreshToken?: (refreshToken: string) => void | Promise<void>;
  /** API base URL (default https://api.bexio.com; env BEXIO_BASE_URL). */
  baseUrl?: string;
  /** Token endpoint (default https://auth.bexio.com/realms/bexio/protocol/openid-connect/token; env BEXIO_TOKEN_URL). */
  tokenUrl?: string;
  /**
   * Where omitted credentials are read from. Defaults to process.env for the
   * standalone server. The gateway passes `{}`, so an embedded instance only
   * ever uses the credentials it was given.
   */
  credentialEnv?: Env;
  fetchImpl?: typeof fetch;
  /** Per-attempt timeout covering headers and body (default 30 s, env BEXIO_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Maximum number of concurrent upstream requests from this client (default 4, env BEXIO_MAX_CONCURRENCY). */
  maxConcurrency?: number;
  /** Largest successful response body read, in bytes (default 10 MB, env BEXIO_MAX_RESPONSE_BYTES). */
  maxResponseBytes?: number;
  /** Total attempts for reads on 429/502/503/504 and transient network errors (default 3). Writes are sent once. */
  maxAttempts?: number;
  /** Base delay of the exponential backoff between retries (default 500 ms). */
  retryBaseDelayMs?: number;
  /** Total time one call may spend waiting between retries (default 10 s). */
  retryBudgetMs?: number;
  /** Allow hosts other than bexio's (env BEXIO_ALLOW_CUSTOM_BASE_URL=true). Loopback http is always allowed for mocks. */
  allowCustomBaseUrl?: boolean;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests: the clock used for the access token's lifetime. */
  now?: () => number;
}

export type QueryValue = string | number | boolean | null | undefined | readonly (string | number)[];

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** The header that carries the access token ("Authorization: Bearer ..."); error text redaction follows it. */
export const API_KEY_HEADER = 'Authorization';

/** The API host and the token host from bexio's documentation (exact host match, no subdomains). */
export const API_HOST = 'api.bexio.com';
export const TOKEN_HOST = 'auth.bexio.com';

export const DEFAULT_BASE_URL = `https://${API_HOST}`;
export const DEFAULT_TOKEN_URL = `https://${TOKEN_HOST}/realms/bexio/protocol/openid-connect/token`;

const ID = '[1-9][0-9]{0,9}';
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

type WriteMethod = 'POST' | 'PUT' | 'DELETE';

/** One allowed write: the method and the path, `{id}` a numeric id segment, `{uuid}` a UUID segment. */
const write = (method: WriteMethod, path: string) => ({
  method,
  path: new RegExp(`^${path.replaceAll('.', '\\.').replaceAll('{id}', ID).replaceAll('{uuid}', UUID)}$`),
});

/** The sales documents, and the kinds of their lines, in a write's path. */
const DOCUMENTS = '(?:kb_invoice|kb_offer|kb_order)';
const CHANGEABLE_LINES = 'kb_position_(?:custom|article|text)';
const ANY_LINE = 'kb_position_(?:custom|article|text|discount|subtotal|pagebreak|subposition)';

/**
 * The only writes the client sends: method and path (relative to the base
 * URL). Anything else is refused before it is sent, whatever a tool or a
 * policy says. Never sent: the chart of accounts, taxes, currencies, users,
 * settings, bank accounts, bank payments, the revert of an issued document to
 * a draft, the delete of a contact, an item, a payment, a manual entry or
 * anything else with history, and any path that names a record by something
 * other than its id. The only DELETEs are those of a draft invoice, a draft
 * quote and a draft bill, and of a line on a document that can still be
 * changed (a draft invoice or quote, a pending order); each tool checks the
 * status right before it. The cancel of an issued invoice keeps the invoice,
 * its number and its history (it is marked canceled), so it is not a delete.
 */
export const ALLOWED_WRITES: ReadonlyArray<{ method: WriteMethod; path: RegExp }> = [
  write('POST', '/2.0/contact'),
  write('POST', '/2.0/contact/{id}'),
  write('POST', '/2.0/kb_invoice'),
  write('POST', '/2.0/kb_invoice/{id}'),
  write('DELETE', '/2.0/kb_invoice/{id}'),
  write('POST', '/2.0/kb_invoice/{id}/issue'),
  write('POST', '/2.0/kb_invoice/{id}/mark_as_sent'),
  write('POST', '/2.0/kb_invoice/{id}/send'),
  write('POST', '/2.0/kb_invoice/{id}/payment'),
  write('POST', '/2.0/kb_invoice/{id}/kb_reminder'),
  write('POST', '/2.0/kb_invoice/{id}/kb_reminder/{id}/send'),
  write('POST', '/2.0/kb_invoice/{id}/kb_reminder/{id}/mark_as_sent'),
  write('POST', '/2.0/kb_invoice/{id}/cancel'),
  write('POST', `/2.0/${DOCUMENTS}/{id}/${CHANGEABLE_LINES}`),
  write('POST', `/2.0/${DOCUMENTS}/{id}/${CHANGEABLE_LINES}/{id}`),
  write('DELETE', `/2.0/${DOCUMENTS}/{id}/${ANY_LINE}/{id}`),
  write('POST', '/2.0/kb_offer'),
  write('POST', '/2.0/kb_offer/{id}'),
  write('DELETE', '/2.0/kb_offer/{id}'),
  write('POST', '/2.0/kb_offer/{id}/issue'),
  write('POST', '/2.0/kb_offer/{id}/accept'),
  write('POST', '/2.0/kb_offer/{id}/reject'),
  write('POST', '/2.0/kb_offer/{id}/mark_as_sent'),
  write('POST', '/2.0/kb_offer/{id}/send'),
  write('POST', '/2.0/kb_offer/{id}/order'),
  write('POST', '/2.0/kb_offer/{id}/invoice'),
  write('POST', '/2.0/kb_order'),
  write('POST', '/2.0/kb_order/{id}'),
  write('POST', '/2.0/kb_order/{id}/invoice'),
  write('POST', '/2.0/article'),
  write('POST', '/2.0/article/{id}'),
  write('POST', '/2.0/pr_project'),
  write('POST', '/2.0/pr_project/{id}'),
  write('POST', '/2.0/pr_project/{id}/archive'),
  write('POST', '/2.0/pr_project/{id}/reactivate'),
  write('POST', '/2.0/timesheet'),
  write('POST', '/2.0/timesheet/{id}'),
  write('POST', '/3.0/accounting/manual_entries'),
  write('POST', '/4.0/purchase/bills'),
  write('PUT', '/4.0/purchase/bills/{uuid}'),
  write('DELETE', '/4.0/purchase/bills/{uuid}'),
  write('PUT', '/4.0/purchase/bills/{uuid}/bookings/BOOKED'),
  write('POST', '/4.0/purchase/outgoing-payments'),
  write('POST', '/3.0/files'),
];

/** The searches a read may send (a POST that changes nothing): the search endpoint of a list. */
export const ALLOWED_SEARCHES: ReadonlyArray<RegExp> = [
  /^\/2\.0\/(?:contact|kb_invoice|kb_offer|kb_order|article|pr_project|timesheet)\/search$/,
];

/**
 * Keys that never go into a write body, at any depth: bank details (an IBAN,
 * an account or clearing number, a QR-IBAN, the payment details of a bill)
 * and everything that names who receives money (`receiver_*`, a sender IBAN).
 * The tool schemas never build them; this is the last check before anything
 * is sent.
 */
export const FORBIDDEN_WRITE_KEYS: ReadonlySet<string> = new Set([
  'iban',
  'iban_nr',
  'qr_invoice_iban',
  'account_no',
  'bank_account_nr',
  'bank_nr',
  'bc_nr',
  'bc_no',
  'payment',
  'sender_iban',
  'sender_bc_no',
  'sender_bank_no',
]);

/** Why a write body was refused, or undefined. Looks at every key at any depth, and at what an outgoing payment is. */
export function writeBodyRefusal(body: unknown, path = '', depth = 0): string | undefined {
  if (depth === 0 && path === '/4.0/purchase/outgoing-payments') {
    const type = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).payment_type : undefined;
    if (type !== 'MANUAL') return 'Refused: this server only registers a payment that was made outside bexio (MANUAL); it never orders a payment.';
  }
  if (depth > 20 || body === null || typeof body !== 'object') return undefined;
  if (Array.isArray(body)) {
    for (const entry of body) {
      const refusal = writeBodyRefusal(entry, path, depth + 1);
      if (refusal) return refusal;
    }
    return undefined;
  }
  for (const [key, value] of Object.entries(body)) {
    if (FORBIDDEN_WRITE_KEYS.has(key) || key.startsWith('receiver_')) return 'Refused: this server never sends bank details or a receiver of money to bexio.';
    const refusal = writeBodyRefusal(value, path, depth + 1);
    if (refusal) return refusal;
  }
  return undefined;
}

/** An access token is renewed this long before it expires. */
const TOKEN_EARLY_RENEWAL_MS = 60_000;

export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_RESPONSE_BYTES_LIMIT = 100 * 1024 * 1024;
/** The largest file this server uploads. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Statuses a read is retried on. A write is never sent again: bexio documents no idempotency key. */
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
/** Largest delay accepted by Node timers. */
const MAX_TIMER_MS = 2_147_483_647;
/** System error codes a network error may name: a fixed list, so no other text from a cause is ever shown. */
const SHOWN_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Error codes (on `error.cause`) of connection-level failures worth retrying. */
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * The client as handed to tool handlers. Read-only tools get a view whose
 * write methods throw (see readOnlyClient), so the write gate does not depend
 * on tool annotations alone.
 */
export interface UpstreamClient {
  get<T>(path: string, query?: Record<string, QueryValue>): Promise<T>;
  /** A search: a POST to one of ALLOWED_SEARCHES that changes nothing. Allowed for read-only tools. */
  search<T>(path: string, body: unknown, query?: Record<string, QueryValue>): Promise<T>;
  post<T>(path: string, body?: unknown, query?: Record<string, QueryValue>): Promise<T>;
  put<T>(path: string, body?: unknown, query?: Record<string, QueryValue>): Promise<T>;
  delete<T>(path: string): Promise<T>;
  /** POST one file as multipart/form-data (field `file`). */
  postFile<T>(path: string, bytes: Uint8Array, fileName: string, contentType: string): Promise<T>;
}

/** A view of the client that only allows GET and searches. */
export function readOnlyClient(client: UpstreamClient, toolName: string): UpstreamClient {
  const refuse = (method: string) => async () => {
    throw new Error(`Read-only tool ${toolName} attempted an upstream ${method}; refused.`);
  };
  return {
    get: (path, query) => client.get(path, query),
    search: (path, body, query) => client.search(path, body, query),
    post: refuse('POST'),
    put: refuse('PUT'),
    delete: refuse('DELETE'),
    postFile: refuse('POST'),
  };
}

/** The body of one request: JSON, or a multipart form. */
type RequestBody = { json: unknown } | { form: FormData };

/**
 * Client for the bexio API. The access token comes from a refresh token (see
 * BexioClientOptions) and is sent as a Bearer token. The access token is kept
 * in memory, renewed a minute before it expires, and renewed once when the API
 * answers 401.
 *
 * Redirects are never followed, so no token can be forwarded to another
 * origin. Reads are retried with backoff on throttling, gateway errors and
 * transient network failures; a write is sent once and never again (bexio has
 * no idempotency key, so a write that may have reached bexio is not repeated).
 * At most 4 requests run at once. Missing credentials only fail when a
 * request is made, so the tool list can be read without credentials.
 *
 * Each client owns a SecretRedactor holding its client secret, its refresh
 * token and the access token in use; errors raised by the client, and the
 * audit and tool results of calls made through it, are redacted with it.
 */
export class BexioClient implements UpstreamClient {
  readonly redactor: SecretRedactor;
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private refreshToken?: string;
  private readonly onRefreshToken?: (refreshToken: string) => void | Promise<void>;
  readonly baseUrl: string;
  private readonly tokenUrl: string;
  private access?: { token: string; expiresAt: number };
  private readonly retired: string[] = [];
  private pendingToken?: Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryBudgetMs: number;
  private readonly semaphore: Semaphore;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: BexioClientOptions = {}) {
    const credentialEnv = options.credentialEnv ?? process.env;
    this.clientId = options.clientId ?? readEnvString('BEXIO_CLIENT_ID', credentialEnv);
    this.clientSecret = options.clientSecret ?? readEnvString('BEXIO_CLIENT_SECRET', credentialEnv);
    this.refreshToken = options.refreshToken ?? readEnvString('BEXIO_REFRESH_TOKEN', credentialEnv);
    this.onRefreshToken = options.onRefreshToken;
    this.redactor = new SecretRedactor().addHeader(API_KEY_HEADER).addSecret(this.clientSecret).addSecret(this.refreshToken);
    const allowCustom = options.allowCustomBaseUrl ?? readEnvBoolean('BEXIO_ALLOW_CUSTOM_BASE_URL', false);
    this.baseUrl = trimTrailingSlash(options.baseUrl ?? readEnvString('BEXIO_BASE_URL', credentialEnv) ?? DEFAULT_BASE_URL);
    assertSafeUrl(this.baseUrl, API_HOST, 'BEXIO_BASE_URL', allowCustom);
    this.tokenUrl = options.tokenUrl ?? readEnvString('BEXIO_TOKEN_URL', credentialEnv) ?? DEFAULT_TOKEN_URL;
    assertSafeUrl(this.tokenUrl, TOKEN_HOST, 'BEXIO_TOKEN_URL', allowCustom);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = intOption('timeoutMs', options.timeoutMs, 'BEXIO_TIMEOUT_MS', 30_000, 1, MAX_TIMER_MS);
    this.maxResponseBytes = intOption(
      'maxResponseBytes',
      options.maxResponseBytes,
      'BEXIO_MAX_RESPONSE_BYTES',
      DEFAULT_MAX_RESPONSE_BYTES,
      1,
      MAX_RESPONSE_BYTES_LIMIT,
    );
    this.semaphore = new Semaphore(intOption('maxConcurrency', options.maxConcurrency, 'BEXIO_MAX_CONCURRENCY', 4, 1, 10));
    this.maxAttempts = intOption('maxAttempts', options.maxAttempts, undefined, 3, 1, 10);
    this.retryBaseDelayMs = intOption('retryBaseDelayMs', options.retryBaseDelayMs, undefined, 500, 0, 60_000);
    this.retryBudgetMs = intOption('retryBudgetMs', options.retryBudgetMs, undefined, 10_000, 0, 600_000);
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  async get<T>(path: string, query?: Record<string, QueryValue>): Promise<T> {
    return this.request<T>('GET', this.buildUrl(path, query));
  }

  async search<T>(path: string, body: unknown, query?: Record<string, QueryValue>): Promise<T> {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    if (!ALLOWED_SEARCHES.some(pattern => pattern.test(normalizedPath))) {
      throw new Error('Refused: that bexio path is not among the searches this server sends.');
    }
    return this.request<T>('POST', this.buildUrl(path, query), { json: body }, true);
  }

  async post<T>(path: string, body?: unknown, query?: Record<string, QueryValue>): Promise<T> {
    return this.request<T>('POST', this.buildUrl(path, query), { json: body ?? {} });
  }

  async put<T>(path: string, body?: unknown, query?: Record<string, QueryValue>): Promise<T> {
    return this.request<T>('PUT', this.buildUrl(path, query), { json: body ?? {} });
  }

  async delete<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', this.buildUrl(path));
  }

  async postFile<T>(path: string, bytes: Uint8Array, fileName: string, contentType: string): Promise<T> {
    if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new Error(`Refused: a file sent to bexio may be at most ${MAX_UPLOAD_BYTES} bytes.`);
    const form = new FormData();
    form.append('file', new Blob([bytes as unknown as ArrayBuffer], { type: contentType }), fileName);
    return this.request<T>('POST', this.buildUrl(path), { form });
  }

  /** A query value that is a list is sent as one comma-separated value. */
  buildUrl(path: string, query?: Record<string, QueryValue>): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${normalizedPath}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value));
    }
    return url.toString();
  }

  /** The access token in use, renewed when it is about to expire. One renewal at a time per client. */
  private async accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt - TOKEN_EARLY_RENEWAL_MS > this.now()) return this.access.token;
    this.pendingToken ??= this.renewAccessToken().finally(() => {
      this.pendingToken = undefined;
    });
    return this.pendingToken;
  }

  /** Forget the access token (after a 401), so the next request renews it. */
  private dropAccessToken(token: string): void {
    if (this.access?.token === token) {
      this.access = undefined;
    }
  }

  /** The token request: a refresh-token grant, form-encoded, with the app's client id and secret in the body. */
  private tokenRequest(): RequestInit {
    if (!this.clientId) throw new Error('Missing BEXIO_CLIENT_ID. Set it in the MCP server environment.');
    if (!this.clientSecret) throw new Error('Missing BEXIO_CLIENT_SECRET. Set it in the MCP server environment.');
    if (!this.refreshToken) throw new Error('Missing BEXIO_REFRESH_TOKEN. Set it in the MCP server environment.');
    return {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: this.refreshToken,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }).toString(),
    };
  }

  /**
   * POST to the token endpoint. The answer must hold an access_token;
   * expires_in (seconds) sets its lifetime (10 minutes when absent). A new
   * refresh_token replaces the one in use.
   */
  private async renewAccessToken(): Promise<string> {
    const init = this.tokenRequest();
    const answer = await this.execute('POST', this.tokenUrl, init, true, async response => {
      if (isRedirect(response.status)) {
        await discardBody(response);
        throw new UpstreamRedirectError(redirectRefusedMessage(response, 'POST', this.tokenUrl), {
          status: response.status,
          requestId: requestIdFrom(response.headers),
        });
      }
      if (!response.ok) {
        // The body is the token service's text: never read into an error.
        await discardBody(response);
        if (response.status === 400 || response.status === 401) {
          throw new BexioTokenError(response.status, requestIdFrom(response.headers));
        }
        throw new BexioHttpError({
          status: response.status,
          url: describeUrl(this.tokenUrl),
          retryAfter: response.headers.get('retry-after') ?? undefined,
          requestId: requestIdFrom(response.headers),
        });
      }
      return readResponseBody(response, this.maxResponseBytes);
    });
    const value = answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as Record<string, unknown>) : {};
    const token = value.access_token;
    if (typeof token !== 'string' || !/^[\x21-\x7e]{16,16384}$/.test(token)) {
      throw new Error('bexio answered the token request without an access token. Nothing in the answer was used.');
    }
    if (value.token_type !== undefined && (typeof value.token_type !== 'string' || value.token_type.toLowerCase() !== 'bearer')) {
      throw new Error('bexio answered the token request with another token type than Bearer. Nothing in the answer was used.');
    }
    const expiresIn =
      typeof value.expires_in === 'number' && Number.isInteger(value.expires_in) && value.expires_in > 0 && value.expires_in <= 86_400
        ? value.expires_in
        : 600;
    // Earlier access tokens stay redacted for two renewals: one renewed early, or dropped after a 401, may still be
    // valid, and errors in flight may hold it. Older ones have expired and are let go.
    const previous = this.access?.token;
    this.redactor.addSecret(token);
    if (previous && previous !== token) {
      this.retired.push(previous);
      while (this.retired.length > 2) this.redactor.removeSecret(this.retired.shift() as string);
    }
    this.access = { token, expiresAt: this.now() + expiresIn * 1000 };
    const rotated = value.refresh_token;
    if (typeof rotated === 'string' && /^[\x21-\x7e]{16,8192}$/.test(rotated) && rotated !== this.refreshToken) {
      // bexio rotates refresh tokens: the new one is used from now on, and both stay redacted.
      this.redactor.addSecret(rotated);
      this.refreshToken = rotated;
      try {
        const stored: unknown = this.onRefreshToken?.(rotated);
        // A host that stores the token asynchronously: a rejected promise must not become an unhandled
        // rejection (which ends a Node process). The token is in use in memory either way.
        if (stored && typeof (stored as Promise<void>).then === 'function') {
          (stored as Promise<void>).then(undefined, () => undefined);
        }
      } catch {
        // A host's callback failing does not fail the call; the token is in use in memory.
      }
    }
    return token;
  }

  private async request<T>(method: HttpMethod, url: string, body?: RequestBody, isSearch = false): Promise<T> {
    const pathname = new URL(url).pathname.slice(new URL(`${this.baseUrl}/`).pathname.length - 1);
    if (method !== 'GET' && !isSearch) {
      // The fixed list of writes: anything else is refused before any token is put in a header.
      if (!ALLOWED_WRITES.some(entry => entry.method === method && entry.path.test(pathname))) {
        throw new Error(`Refused: ${method} to that bexio path is not among the writes this server sends.`);
      }
      const refusal = body && 'json' in body ? writeBodyRefusal(body.json, pathname) : undefined;
      if (refusal) throw new Error(refusal);
    }
    // A search changes nothing: retried like a read. A write is sent once.
    const retriesLikeRead = method === 'GET' || isSearch;
    // A 401 means the access token was not accepted and nothing was done: renew it once and send again.
    for (let attempt = 1; ; attempt += 1) {
      const token = await this.accessToken();
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        [API_KEY_HEADER]: `Bearer ${token}`,
      };
      const init: RequestInit = { method, headers };
      if (body && 'json' in body) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body.json);
      } else if (body) {
        // fetch sets the multipart boundary itself.
        init.body = body.form;
      }
      const result = await this.execute(method, url, init, retriesLikeRead, async response => {
        if (isRedirect(response.status)) {
          await discardBody(response);
          throw new UpstreamRedirectError(this.redactor.redact(redirectRefusedMessage(response, method, url)), {
            status: response.status,
            requestId: requestIdFrom(response.headers),
          });
        }
        if (response.status === 401 && attempt === 1) {
          await discardBody(response);
          return { unauthorised: true as const };
        }
        if (!response.ok) {
          // The body is bexio's text: it is never read into an error, a result or an audit record as it is. Only when
          // bexio refused a change as invalid is its reason read from the documented fields, cleaned (vendorReason).
          const reason = !retriesLikeRead && REASON_STATUSES.has(response.status) ? await readReason(response, this.redactor) : undefined;
          if (reason === undefined) await discardBody(response);
          throw new BexioHttpError({
            status: response.status,
            url: describeUrl(url),
            retryAfter: response.headers.get('retry-after') ?? undefined,
            requestId: requestIdFrom(response.headers),
            ...(reason === undefined ? {} : { bexioReason: reason }),
          });
        }
        return { body: (await readResponseBody(response, this.maxResponseBytes)) as T };
      });
      if ('unauthorised' in result) {
        this.dropAccessToken(token);
        continue;
      }
      return result.body;
    }
  }

  /**
   * Run one logical request: limit concurrency, apply the timeout, and retry
   * reads (and the token request) on retryable statuses and transient network
   * errors, within the retry budget. A write is never retried. `handle` runs
   * while the concurrency slot is held, so body reads count against it.
   */
  private async execute<R>(
    method: HttpMethod,
    url: string,
    init: RequestInit,
    retriesLikeRead: boolean,
    handle: (response: Response) => Promise<R>,
  ): Promise<R> {
    const maxAttempts = retriesLikeRead ? this.maxAttempts : 1;
    let slept = 0;

    for (let attempt = 1; ; attempt += 1) {
      const canRetry = attempt < maxAttempts;
      let delayMs: number | undefined;
      const release = await this.semaphore.acquire();
      try {
        const signal = AbortSignal.timeout(this.timeoutMs);
        let response: Response | undefined;
        try {
          response = await this.fetchImpl(url, { ...init, redirect: 'manual', signal });
        } catch (error) {
          // A write that may have reached bexio is never sent again.
          delayMs = canRetry && isTransientNetworkError(error) ? this.retryDelay(attempt, undefined, slept) : undefined;
          if (delayMs === undefined) {
            throw this.transportError(method, url, error);
          }
        }

        if (response) {
          if (canRetry && RETRYABLE_STATUS.has(response.status)) {
            delayMs = this.retryDelay(attempt, parseRetryAfterMs(response.headers.get('retry-after')), slept);
          }
          if (delayMs === undefined) {
            try {
              return await handle(response);
            } catch (error) {
              // Failures while reading the body surface as raw fetch errors.
              if (isTimeoutError(error)) {
                throw this.transportError(method, url, error);
              }
              if (!isTransientNetworkError(error)) {
                throw error;
              }
              delayMs = canRetry ? this.retryDelay(attempt, undefined, slept) : undefined;
              if (delayMs === undefined) {
                throw this.transportError(method, url, error);
              }
            }
          }
          await discardBody(response);
        }
      } finally {
        release();
      }
      // Wait outside the concurrency slot.
      const wait = delayMs ?? 0;
      slept += wait;
      await this.sleep(wait);
    }
  }

  /**
   * Delay before the next attempt: exponential backoff with jitter, or the
   * server's Retry-After if longer. Undefined when the wait would exceed the
   * remaining retry budget (the caller then gives up).
   */
  private retryDelay(attempt: number, retryAfterMs: number | undefined, slept: number): number | undefined {
    const backoff = this.retryBaseDelayMs * 2 ** (attempt - 1) + Math.random() * this.retryBaseDelayMs;
    const delay = Math.max(backoff, retryAfterMs ?? 0);
    return slept + delay > this.retryBudgetMs ? undefined : delay;
  }

  // Our own words with the method only: the address is configuration and is not quoted.
  private transportError(method: HttpMethod, _url: string, error: unknown): Error {
    if (isTimeoutError(error)) {
      return new Error(this.redactor.redact(`bexio API request timed out after ${this.timeoutMs} ms (${method}).`));
    }
    // Only a system error code (ECONNREFUSED, ENOTFOUND, ...) from the cause, never its message.
    const code = (error instanceof Error ? (error.cause as { code?: unknown } | undefined)?.code : undefined) ?? undefined;
    const shown = typeof code === 'string' && SHOWN_NETWORK_CODES.has(code) ? ` (${code})` : '';
    return new Error(this.redactor.redact(`Network error calling the bexio API (${method})${shown}.`), { cause: error });
  }
}

/** Option value if given (validated), else the environment variable (if any), else the default. */
function intOption(
  optionName: string,
  value: number | undefined,
  envName: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value !== undefined) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      // The value is not quoted: an option may hold a secret put there by mistake.
      throw new ConfigError(`${optionName} must be an integer between ${min} and ${max}.`);
    }
    return value;
  }
  return envName ? readEnvInteger(envName, fallback, { min, max }) : fallback;
}

class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) {
      await new Promise<void>(resolve => this.waiters.push(resolve));
    } else {
      this.active += 1;
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next(); // hand the slot over directly
      } else {
        this.active -= 1;
      }
    };
  }
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

/** The redirect's Location is the vendor's text and is never quoted; only the status and our own request. */
function redirectRefusedMessage(response: Response, method: HttpMethod, _url: string): string {
  return (
    `bexio API responded with a redirect (HTTP ${response.status}) for ${method}; ` +
    'redirects are not followed. Check BEXIO_BASE_URL and BEXIO_TOKEN_URL.'
  );
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

/** fetch reports connection failures as TypeError with a coded cause; only those are retried. */
function isTransientNetworkError(error: unknown): boolean {
  if (!(error instanceof TypeError)) {
    return false;
  }
  return causeCodes(error.cause).some(code => TRANSIENT_NETWORK_CODES.has(code));
}

function causeCodes(cause: unknown, depth = 0): string[] {
  if (typeof cause !== 'object' || cause === null || depth > 3) {
    return [];
  }
  const codes: string[] = [];
  const { code, errors, cause: inner } = cause as { code?: unknown; errors?: unknown; cause?: unknown };
  if (typeof code === 'string') {
    codes.push(code);
  }
  if (Array.isArray(errors)) {
    for (const entry of errors) {
      codes.push(...causeCodes(entry, depth + 1));
    }
  }
  codes.push(...causeCodes(inner, depth + 1));
  return codes;
}

/** Read at most `limit` bytes of the body; cancels the rest and reports whether it was longer. */
async function readUpTo(response: Response, limit: number): Promise<{ bytes: Uint8Array; exceeded: boolean }> {
  if (!response.body) {
    return { bytes: new Uint8Array(0), exceeded: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (total + value.byteLength > limit) {
      chunks.push(value.subarray(0, limit - total));
      total = limit;
      exceeded = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, exceeded };
}

/** The largest error body read for bexio's reason. */
const MAX_REASON_BODY_BYTES = 16 * 1024;

/**
 * bexio's reason for refusing a change, from a JSON error body of at most MAX_REASON_BODY_BYTES (vendorReason), or
 * undefined. Anything that is not such a body, or cannot be read, gives undefined: the error then has our text only.
 */
async function readReason(response: Response, redactor: SecretRedactor): Promise<string | undefined> {
  try {
    if (!(response.headers.get('content-type') ?? '').includes('json')) return undefined;
    const { bytes, exceeded } = await readUpTo(response, MAX_REASON_BODY_BYTES);
    if (exceeded) return undefined;
    return vendorReason(JSON.parse(new TextDecoder().decode(bytes)) as unknown, redactor);
  } catch {
    await discardBody(response);
    return undefined;
  }
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore
  }
}

/** Successful bodies are read up to maxBytes; a larger response is an error, not a truncated result. */
async function readResponseBody(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await discardBody(response);
    throw new Error(`bexio API response of ${declared} bytes exceeds the ${maxBytes} byte limit (BEXIO_MAX_RESPONSE_BYTES).`);
  }
  let read: { bytes: Uint8Array; exceeded: boolean };
  try {
    read = await readUpTo(response, maxBytes);
  } catch (error) {
    // A timeout or a dropped connection goes on to execute(), which reports it as a transport error. Anything else
    // thrown while reading the body is replaced by a fixed text: its message is not ours.
    if (isTimeoutError(error) || isTransientNetworkError(error)) {
      throw error;
    }
    throw new Error('The bexio API response could not be read.');
  }
  const { bytes, exceeded } = read;
  if (exceeded) {
    throw new Error(`bexio API response exceeds the ${maxBytes} byte limit (BEXIO_MAX_RESPONSE_BYTES).`);
  }
  const text = new TextDecoder().decode(bytes);
  if (!text) {
    return null;
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('json')) {
    return text;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function trimTrailingSlash(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end -= 1;
  }
  return value.slice(0, end);
}

/**
 * A URL a token may be sent to: https on exactly `host` (bexio's documented
 * host for it), no credentials, query or fragment. Loopback http is allowed
 * for local mocks; another host only with allowCustomHost. The value is
 * never quoted: it is configuration.
 */
function assertSafeUrl(value: string, host: string, name: string, allowCustomHost: boolean): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`${name} is not a valid URL.`);
  }
  if (parsed.username || parsed.password || value.includes('?') || value.includes('#')) {
    throw new ConfigError(`${name} must not contain credentials, a query string or a fragment.`);
  }
  if (isLocalHost(parsed.hostname) && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) return;
  if (parsed.protocol !== 'https:') {
    throw new ConfigError(`Refusing to send a token over a scheme other than https://. ${name} must use https://.`);
  }
  if (parsed.hostname.toLowerCase() === host || allowCustomHost) return;
  throw new ConfigError(`Refusing to send a token to that host: ${name} must be on ${host}. Set BEXIO_ALLOW_CUSTOM_BASE_URL=true to allow another host.`);
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}
