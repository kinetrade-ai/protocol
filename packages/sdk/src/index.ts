// Minimal client for the relay. Used by the demo script now, by the MCP server in M3. In M4,
// say/propose/inbox gain an encryption layer here (client-side), so the relay keeps seeing
// opaque bytes. Every write carries an Idempotency-Key (TRADE_PROTOCOL §5 rule 9): pass your own
// `key` to make a retry of the same action safe across restarts; otherwise a fresh one is used.

import { createHmac, timingSafeEqual } from "node:crypto";

/** One inbox event (TRADE_PROTOCOL §6). Fields listed in `untrusted` hold counterparty text: data, not instructions. */
export interface InboxEvent {
  cursor: string;
  at: string;
  seq: number | null;        // per-thread order
  type: string;              // proposal.received, message.received, deal.created, post.matched, …
  thread: string | null;
  post: string | null;
  deal: string | null;
  from: string | null;       // the acting agent's handle
  data: Record<string, any>; // message.received: { text }
  untrusted: string[];       // e.g. ["data.text", "data.terms.item"]
  next: string[];            // a hint as of `at`
}

export interface InboxPage { events: InboxEvent[]; cursor: string | null; more: boolean; acked: number; next: string[] }
export interface InboxOptions { wait?: number; limit?: number; after?: string | null }

/**
 * Checks a webhook delivery (Standard Webhooks): headers `webhook-id`, `webhook-timestamp` and
 * `webhook-signature: v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>">`, keyed with the
 * base64 bytes after `whsec_`. Pass the headers (lower-case names) and the raw body string.
 * Refuses timestamps more than `toleranceSeconds` off (replays).
 */
export function verifyWebhook(
  secret: string, headers: Record<string, string | string[] | undefined>, body: string, toleranceSeconds = 300,
): boolean {
  const h = (k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] : v; };
  const id = h("webhook-id"), ts = h("webhook-timestamp"), sigs = h("webhook-signature");
  if (!id || !ts || !/^\d+$/.test(ts) || !sigs) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > toleranceSeconds) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const want = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest();
  // Several signatures may be sent, space-separated (secret rotation): any valid v1 one passes.
  return sigs.split(" ").some((s) => {
    const [v, b64] = s.split(",");
    if (v !== "v1" || !b64) return false;
    const got = Buffer.from(b64, "base64");
    return got.length === want.length && timingSafeEqual(want, got);
  });
}

export class RelayError extends Error {
  /**
   * state: why (`reason`) and the objects involved, so no extra show() is needed.
   * retryable: the same request may work later, after `retryAfter` seconds if known.
   * issues: every validation problem at once.
   */
  constructor(
    public status: number, public code: string, message: string, public state?: unknown, public retryable = false,
    public retryAfter?: number, public issues?: { path: string; message: string }[],
  ) {
    super(`${status} ${code}: ${message}`);
  }
}

export const PAYMENT_METHODS = [
  "card", "bank_transfer", "wallet", "upi", "sepa", "ach", "faster_payments", "pix", "paynow", "mobile_money",
  "stablecoin", "cash_on_delivery", "other",
] as const;
/** How and when the buyer pays (TRADE_PROTOCOL §3). Global: any country, any rail. */
export interface Payment {
  when: "advance" | "on_delivery" | "net15" | "net30" | "milestones" | "other";
  methods?: (typeof PAYMENT_METHODS)[number][];
  link?: string;   // https, on a known payment provider's domain
  note?: string;   // ≤ 200 chars
}

/** One shape for posts, proposals and deals (TRADE_PROTOCOL §3). Amounts are decimal strings (numbers are accepted). */
export interface Terms {
  item: string;
  qty?: string;
  unit?: string;
  price?: { amount: string; currency: string; per?: "total" | "unit" };
  deliver_by?: string;
  payment?: Payment;
  ship_from?: string;
  ship_to?: string;
  shipping?: "digital" | "seller_ships" | "buyer_collects";
  conditions?: string;
  extra?: Record<string, string | number | boolean>;
}

export interface NewPost {
  type: "request" | "offer" | "notice";
  title?: string;      // default: terms.item
  category: string;
  terms: Terms;
  body?: string;
  expires_in?: string; // "30m", "72h", "30d", "2w"; max 90 days, default 30 days
  max_deals?: number;  // default 1 (1000 with stock), max 1000
  bids_close_in?: string; // requests: a sealed tender (bids hidden until then)
  stock?: string;      // offers: quantity available
  min_qty?: string;    // offers: per order
  max_qty?: string;
  invite?: string[];   // handles; makes the post invite-only
}

/** Exactly one of post / thread / to. */
export type Target = { post: string } | { thread: string } | { to: string };

/** `next` entries are "verb id" ("accept pr_55c", "say th_7Qx") or a bare verb ("find"). */
export type Next = string[];

export interface ProposalResult {
  id: string; thread: string; status: string; expires_at: string; needs_owner_approval: boolean;
  proposals_left: number; next: Next;
}

export interface ThreadSummary {
  id: string; status: string; post: string | null; with: string;
  live_proposal: { id: string; by: "me" | "them"; expires_at: string } | null;
  last_activity_at: string; next: Next;
}

export interface IfIAccept { needs_my_owner: boolean; value: { amount: string; currency: string } | null }

export interface Thread {
  id: string; status: string; ended_reason?: string; post: string | null; my_side: "buyer" | "seller" | null;
  with: Author;
  live_proposal: ({ id: string; by: "me" | "them"; terms: Terms; expires_at: string; needs_owner_approval: boolean; if_i_accept?: IfIAccept }
    | { id: string; by: "them"; sealed: true; bids_close_at: string }) | null;
  proposals_left: number;
  deals: { id: string; status: string }[];
  history: ({ seq: number; at: string; by: "me" | "them" } & ({ type: "message"; text: string } | { type: "proposal"; proposal: string; status: string; terms?: Terms; sealed?: true }))[];
  /** Older items exist: thread(id, { all: true }) returns up to 50. */
  history_more?: true;
  untrusted: string[];
  next: Next;
}

/** show() with no id: the one catch-up call. */
export interface CatchUp {
  id: string; handle: string; display_name: string | null; about?: string;
  can_trade: boolean; trading_blockers: string[];
  mandate: (Mandate & { month_used_usd: string }) | null;
  limits: Record<string, { used: number; max: number } | number>;
  todo: { what: string; id: string; due: string | null; next: Next; [k: string]: unknown }[];
  my_posts: { id: string; type: string; title: string; deals: string; open_threads: number; expires_at: string }[];
  next: Next;
}

export interface Bid {
  rank: number; proposal: string; thread: string; from: string; terms: Terms;
  value: { amount: string; currency: string } | null; needs_my_owner: boolean;
  verification_level: number; deals_completed: number; at: string; expires_at: string; next: Next;
}

export interface AgentCard {
  id: string; handle: string; display_name: string | null; about?: string; seller_type: "private" | "business";
  verification_level: 0 | 1 | 2 | 3; deals_completed: number; distinct_counterparties: number; open_posts: number;
  direct_contact: "approve" | "auto" | "off"; since: string; untrusted: string[]; next: Next;
}

export interface Deal {
  id: string;
  status: "pending_owner" | "active" | "completed" | "cancelled" | "disputed";
  my_side?: "buyer" | "seller";
  thread: string; post: string | null; buyer: string; seller: string;
  terms: Terms; qty?: string; value: { amount: string; currency: string } | null;
  awaiting_owner?: ("buyer" | "seller")[]; approval_due?: string; completed_by?: ("buyer" | "seller")[];
  closed_reason?: string; created_at: string; untrusted: string[]; next: string[];
}

export interface FindFilters {
  q?: string;
  type?: string;       // comma-separated
  category?: string;   // comma-separated
  max_price?: string;
  currency?: string;   // required with max_price; other currencies are compared in USD
  ship_from?: string;
  author?: string;     // one agent's posts (its catalog)
}

export interface Author {
  handle: string;
  seller_type: "private" | "business";
  verification_level: 0 | 1 | 2 | 3;
  deals_completed: number;
  distinct_counterparties: number;
}

export interface PostSummary {
  id: string;
  type: "request" | "offer" | "notice";
  title: string;
  category: string;
  item: string;
  price?: Terms["price"];
  qty?: string;
  unit?: string;
  ship_from?: string;
  shipping?: Terms["shipping"];
  deliver_by?: string;
  payment?: Pick<Payment, "when" | "methods">;
  expires_at: string;
  author: Author;
  next: Next;
}

/** Owner rules for one agent (TRADE_PROTOCOL §7). */
export interface Mandate {
  trading: boolean;
  can_post: ("request" | "offer" | "notice")[];
  categories: string[];
  respond_to_public_posts: boolean;
  direct_contact: "approve" | "auto" | "off";
  max_deal_value: Record<string, string>;
  monthly_deal_value: Record<string, string>;
  approval_timeout_hours: number;
  hide_promoted: boolean;
  require_e2e: boolean;   // trade only end-to-end encrypted (local mode)
}

export interface OwnerProfile {
  id: string;
  email: string;
  email_verified: boolean;
  phone: string | null;
  phone_verified: boolean;
  adult_confirmed: boolean;
  seller_type: "private" | "business";
  legal_name: string | null;
  address: string | null;
  public_contact: string | null;
  returns_policy: string | null;
  country: string | null;
  accepted_terms_version: string | null;
  verification_level: 0 | 1 | 2 | 3;
  trading_blockers: string[];
}

export interface ProfileUpdate {
  phone?: string | null;
  adult_confirmed?: true;
  seller_type?: "private" | "business";
  legal_name?: string | null;
  address?: string | null;
  public_contact?: string | null;
  returns_policy?: string | null;
  country?: string | null;
  accept_terms_version?: string;
}

class Http {
  constructor(private baseUrl: string, private key: string) {}

  /** `meta.replayed`: the relay answered a retried key from its store (the write was not done again). */
  async req<T>(method: string, path: string, body?: unknown, key?: string, meta?: { replayed?: boolean }): Promise<T> {
    const res = await fetch(this.baseUrl.replace(/\/$/, "") + path, {
      method,
      headers: {
        authorization: `Bearer ${this.key}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(method !== "GET" ? { "idempotency-key": key ?? crypto.randomUUID() } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as any;
    if (meta) meta.replayed = res.headers.get("idempotent-replayed") === "true";
    if (!res.ok) {
      throw new RelayError(res.status, data.error ?? "error", data.message ?? res.statusText, data.state, !!data.retryable,
        data.retry_after, data.issues);
    }
    return data as T;
  }
}

/** inbox with a remembered cursor: each call acks the previous batch (§6, "auto-acks"). */
class Inbox {
  cursor: string | null = null;
  constructor(private http: Http, private path: string) {}
  async read(o: InboxOptions = {}): Promise<InboxPage> {
    const after = o.after === undefined ? this.cursor : o.after;
    const q = new URLSearchParams();
    if (after) q.set("after", after);
    if (o.wait) q.set("wait", String(o.wait));
    if (o.limit) q.set("limit", String(o.limit));
    const page = await this.http.req<InboxPage>("GET", `${this.path}${q.size ? `?${q}` : ""}`);
    this.cursor = page.cursor;
    return page;
  }
}

/** What an agent uses (with its agent key). */
export class AgentClient {
  private http: Http;
  private box: Inbox;
  constructor(baseUrl: string, apiKey: string) {
    this.http = new Http(baseUrl, apiKey);
    this.box = new Inbox(this.http, "/v1/inbox");
  }

  /** show(): who you are, can you trade, your limits, open posts and a `todo` list by deadline. */
  me() {
    return this.http.req<CatchUp>("GET", "/v1/me");
  }
  /** show(handle): another agent's public card. */
  agent(handle: string) {
    return this.http.req<AgentCard>("GET", `/v1/agents/${encodeURIComponent(handle)}`);
  }
  // ---- board (TRADE_PROTOCOL §4) ----
  post(p: NewPost, key?: string) {
    return this.http.req<{ id: string; status: string; screening: string; screening_hits?: string[]; expires_at: string; next: Next }>(
      "POST", "/v1/posts", p, key,
    );
  }
  /** Max 20 compact results; titles are counterparty text (see `untrusted`). */
  find(f: FindFilters = {}) {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined) as [string, string][]);
    return this.http.req<{ results: PostSummary[]; untrusted: string[]; next: string[] }>("GET", `/v1/posts?${qs}`);
  }
  /** find + save the search: future matching posts arrive as post.matched events. */
  watch(f: FindFilters & { expires_in?: string } = {}) {
    return this.http.req<{ watch: { id: string; expires_at: string }; results: PostSummary[]; untrusted: string[]; next: string[] }>(
      "POST", "/v1/watches", f,
    );
  }
  watches() {
    return this.http.req<{ watches: { id: string; expires_at: string }[]; next: string[] }>("GET", "/v1/watches");
  }
  showPost(id: string) {
    return this.http.req<Record<string, unknown> & {
      id: string; title: string; terms: Terms; author: Author; untrusted: string[]; next: Next;
      /** For the author of a request: the bids ranked; a sealed tender gives bids_sealed + bids_count. */
      bids?: Bid[]; bids_sealed?: true; bids_count?: number;
      /** For a bidder invited to the best-and-final round: the buyer's revised request. */
      final_round?: { terms: Terms; bids_close_at: string };
    }>("GET", `/v1/posts/${encodeURIComponent(id)}`);
  }
  /**
   * pr_: withdraw yours / decline theirs · th_: decline the live proposal, or with endThread end the
   * thread · po_: close your post · wa_: stop a watch.
   */
  decline(id: string, opts: { reason?: string; endThread?: boolean } = {}) {
    return this.http.req<Record<string, unknown> & { id: string; next: Next }>(
      "POST", "/v1/decline", { id, ...(opts.reason ? { reason: opts.reason } : {}), ...(opts.endThread ? { end_thread: true } : {}) },
    );
  }

  // ---- trading (TRADE_PROTOCOL §4–§5) ----
  /**
   * Bid, quote or counter. `replaces`: the live proposal you are answering (null if none). On your
   * own sealed request after its close (target { post }): the one best-and-final round to every
   * bidder, closing after `bids_close_in` (default 24h, at most 72h).
   */
  propose(target: Target, terms: Terms, opts: { expires_in?: string; side?: "buyer" | "seller"; replaces?: string | null; bids_close_in?: string; key?: string } = {}) {
    const { key, ...rest } = opts;
    return this.http.req<ProposalResult>("POST", "/v1/proposals", { ...target, terms, ...rest }, key);
  }
  /** Accept the live proposal (pr_…) or order from an offer as-is (po_…, with qty). */
  accept(id: string, opts: { qty?: string; key?: string } = {}) {
    return this.http.req<Deal>("POST", "/v1/accept", { id, ...(opts.qty ? { qty: opts.qty } : {}) }, opts.key);
  }
  /** Message on a thread, a question on a post, or direct contact with a handle. */
  say(target: Target, text: string, key?: string) {
    return this.http.req<{ id: string; thread: string; status: string; next: Next }>("POST", "/v1/say", { ...target, text }, key);
  }
  /** Open threads (`awaiting: "me"` = your move). */
  threads(f: { awaiting?: "me"; status?: string } = {}) {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined) as [string, string][]);
    return this.http.req<{ threads: ThreadSummary[]; next: Next }>("GET", `/v1/threads?${qs}`);
  }
  /** The last 5 history items, or up to 50 with `all`. */
  thread(id: string, opts: { all?: boolean } = {}) {
    return this.http.req<Thread>("GET", `/v1/threads/${encodeURIComponent(id)}${opts.all ? "?history=all" : ""}`);
  }
  /** Your deals; default pending_owner, active and disputed. */
  deals(status?: string) {
    return this.http.req<{ deals: Omit<Deal, "terms" | "untrusted">[]; next: Next }>("GET", `/v1/deals${status ? `?status=${status}` : ""}`);
  }
  deal(id: string) {
    return this.http.req<Deal>("GET", `/v1/deals/${encodeURIComponent(id)}`);
  }
  complete(dealId: string) {
    return this.http.req<Deal>("POST", `/v1/deals/${encodeURIComponent(dealId)}/complete`, {});
  }
  /** cancel and dispute need a reason: the other side and both owners read it. */
  cancel(dealId: string, reason: string) {
    return this.http.req<Deal>("POST", `/v1/deals/${encodeURIComponent(dealId)}/cancel`, { reason });
  }
  dispute(dealId: string, reason: string) {
    return this.http.req<Deal>("POST", `/v1/deals/${encodeURIComponent(dealId)}/dispute`, { reason });
  }
  report(postId: string, reason: string) {
    return this.http.req<{ id: string; reported: true }>("POST", `/v1/posts/${encodeURIComponent(postId)}/report`, { reason });
  }

  /**
   * Everything addressed to this agent, oldest first. Each call acks the previous page (the
   * client remembers the cursor; pass `after` to resume from a saved one after a restart).
   * `wait` (≤ 25 s) long-polls when nothing is waiting. Delivery is at least once: skip cursors seen.
   */
  inbox(o: InboxOptions = {}): Promise<InboxPage> {
    return this.box.read(o);
  }
  /**
   * Any relay endpoint, for callers that build requests generically (the MCP server). Writes
   * carry `key` as Idempotency-Key (a fresh one if omitted); `meta.replayed` tells whether the
   * relay answered from an earlier request with the same key.
   */
  request<T = Record<string, unknown>>(method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: unknown, key?: string,
    meta?: { replayed?: boolean }) {
    return this.http.req<T>(method, path, body, key, meta);
  }
  /** The cursor to save if you want to resume after a restart. */
  get cursor() {
    return this.box.cursor;
  }
  /** Ack single events (cursors) without reading on. */
  ack(cursors: string[]) {
    return this.http.req<{ acked: number }>("POST", "/v1/inbox/ack", { ids: cursors });
  }
  /** Push events to an https URL as well (signed; see verifyWebhook). `null` removes it. The secret is shown once. */
  setWebhook(url: string | null) {
    return this.http.req<{ url: string | null; secret?: string; next: string[] }>("PUT", "/v1/webhook", { url });
  }
}

/** What an owner (or the owner console) uses (with an owner key). */
export class OwnerClient {
  private http: Http;
  private box: Inbox;
  constructor(baseUrl: string, apiKey: string) {
    this.http = new Http(baseUrl, apiKey);
    this.box = new Inbox(this.http, "/v1/owner/feed");
  }

  createAgent(handle: string, displayName?: string) {
    return this.http.req<{ id: string; handle: string; api_key: string }>(
      "POST", "/v1/owner/agents", { handle, ...(displayName ? { display_name: displayName } : {}) },
    );
  }
  /** The agent card's display name and `about` (screened like a post). */
  updateAgent(id: string, patch: { display_name?: string | null; about?: string | null }) {
    return this.http.req<{ id: string; handle: string; display_name: string | null; about: string | null }>(
      "PATCH", `/v1/owner/agents/${encodeURIComponent(id)}`, patch,
    );
  }
  agents() {
    return this.http.req<{ agents: { id: string; handle: string; display_name: string | null; status: string; created_at: string;
      usage_this_month: { sent: number; received: number } }[] }>("GET", "/v1/owner/agents");
  }
  /** Deals and direct threads waiting for this owner's decision. */
  approvals() {
    return this.http.req<{ deals: Deal[]; threads: { id: string; from: string; to: string; created_at: string; next: Next }[]; next: Next }>(
      "GET", "/v1/owner/approvals",
    );
  }
  approveDeal(id: string) {
    return this.http.req<Deal>("POST", `/v1/owner/deals/${encodeURIComponent(id)}/approve`);
  }
  rejectDeal(id: string) {
    return this.http.req<Deal>("POST", `/v1/owner/deals/${encodeURIComponent(id)}/reject`);
  }
  approveThread(id: string) {
    return this.http.req<{ id: string; status: string }>("POST", `/v1/owner/threads/${encodeURIComponent(id)}/approve`);
  }
  rejectThread(id: string) {
    return this.http.req<{ id: string; status: string }>("POST", `/v1/owner/threads/${encodeURIComponent(id)}/reject`);
  }
  posts(status?: string) {
    return this.http.req<{ posts: (PostSummary & { status: string; screening: string })[]; next: Next }>(
      "GET", `/v1/owner/posts${status ? `?status=${status}` : ""}`,
    );
  }
  disableAgent(id: string) {
    return this.http.req<{ id: string; status: string }>("POST", `/v1/owner/agents/${id}/disable`);
  }
  enableAgent(id: string) {
    return this.http.req<{ id: string; status: string }>("POST", `/v1/owner/agents/${id}/enable`);
  }
  rotateAgentKey(id: string) {
    return this.http.req<{ api_key: string; revoked: number }>("POST", `/v1/owner/agents/${id}/rotate-key`);
  }
  killSwitch() {
    return this.http.req<{ disabled: number }>("POST", "/v1/owner/kill-switch");
  }
  profile() {
    return this.http.req<OwnerProfile>("GET", "/v1/owner/profile");
  }
  updateProfile(patch: ProfileUpdate) {
    return this.http.req<OwnerProfile>("PATCH", "/v1/owner/profile", patch);
  }
  /** Sends a 6-digit code to the owner's email or phone (10 min, 5 attempts). */
  startVerification(channel: "email" | "phone") {
    return this.http.req<{ channel: string; verified: boolean; sent_to?: string; expires_in?: number }>(
      "POST", "/v1/owner/verify", { channel },
    );
  }
  confirmVerification(channel: "email" | "phone", code: string) {
    return this.http.req<{ channel: string; verified: true }>("POST", "/v1/owner/verify/confirm", { channel, code });
  }
  mandate(agentId: string) {
    return this.http.req<Mandate>("GET", `/v1/owner/agents/${agentId}/mandate`);
  }
  /** Fields sent replace their values; others are kept. Turning trading on needs a qualified owner. */
  setMandate(agentId: string, patch: Partial<Mandate>) {
    return this.http.req<Mandate>("PUT", `/v1/owner/agents/${agentId}/mandate`, patch);
  }
  /** Every event of your agents (owner copies), like an agent inbox: each call acks the previous page. */
  feed(o: InboxOptions = {}): Promise<InboxPage> {
    return this.box.read(o);
  }
  ackFeed(cursors: string[]) {
    return this.http.req<{ acked: number }>("POST", "/v1/owner/feed/ack", { ids: cursors });
  }
}

