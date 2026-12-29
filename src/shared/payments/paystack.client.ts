import crypto from 'crypto';
import { paystackBaseUrl } from '../load-test/load-test.config.js';

// ─────────────────────────────────────────
//  PAYSTACK CLIENT
//
//  Knows Paystack and nothing else — no Event, Tenant, Guest or tier
//  concepts. Same separation as sms.engine.ts / email.engine.ts, built
//  that way deliberately and reused unmodified ever since. Every
//  function here speaks Paystack's vocabulary (subaccounts, channels,
//  bearer) and integer cents — never Decimal, never a float rand
//  amount. Callers convert at the money.util.ts boundary before they
//  ever reach this file.
//
//  PAYSTACK_SECRET_KEY is validated at MODULE LOAD, not lazily at first
//  call: a payment module that silently no-ops because a key was never
//  set is worse than one that refuses to start. Any router that
//  transitively imports this file (payment-account, payment-webhook)
//  will therefore fail app.ts's startup import chain immediately if the
//  key is missing, before the server ever binds a port.
// ─────────────────────────────────────────

// The real Paystack, always, except in a load test (EG-80), which names its
// fake; refused on a deployed server (load-test.config.ts).
const PAYSTACK_BASE_URL = paystackBaseUrl();

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;
if (!PAYSTACK_SECRET_KEY) {
  throw new Error(
    'PAYSTACK_SECRET_KEY is not defined in .env — the payments module cannot start without it.'
  );
}

// Re-assigned to a const of a narrowed type so every call site below
// gets `string`, not `string | undefined`, without a non-null
// assertion at each use.
const SECRET_KEY: string = PAYSTACK_SECRET_KEY;

// ─────────────────────────────────────────
//  ERROR
//
//  Carries Paystack's own `message` field — the whole point of a
//  dedicated error type is that a caller can surface "Invalid account
//  number" or "Could not resolve account name" to the tenant admin
//  instead of a generic "something went wrong". See paystack.com/docs's
//  transaction/subaccount error shapes: a non-2xx response, or a 2xx
//  with `status: false`, both carry a human-readable `message`.
// ─────────────────────────────────────────
// What kind of failure, decided once here so every caller treats it the
// same way (payments release 1):
//   rejected     — Paystack answered with a 4xx (other than 429) or a 2xx
//                  with status:false: it refused this request. Retrying the
//                  same request won't help.
//   rate_limited — 429. Safe to retry later.
//   server       — 5xx. Paystack's own trouble; for a write, the outcome is
//                  uncertain.
//   timeout      — no answer within PAYSTACK_TIMEOUT_MS. For a write, the
//                  outcome is uncertain: Paystack may have acted anyway.
//   network      — couldn't reach Paystack at all, or the connection broke.
export type PaystackFailureKind = 'rejected' | 'rate_limited' | 'server' | 'timeout' | 'network';

export class PaystackApiError extends Error {
  paystackMessage: string;
  httpStatus: number;
  kind: PaystackFailureKind;
  // The exact response body Paystack (or a description of a network/
  // parse failure when there wasn't one) returned — never rebuilt or
  // paraphrased. Callers that write a PaymentLedgerEntry for a failed
  // charge attempt must store THIS, not just `paystackMessage`: a
  // dispute investigated months from now needs the real bytes Paystack
  // sent, not our own summary of them. See describePaystackFailure
  // below, which every payment-initiating call site should route
  // through rather than hand-rolling this extraction again.
  raw: unknown;

  constructor(paystackMessage: string, httpStatus: number, raw: unknown, kind?: PaystackFailureKind) {
    super(`Paystack request failed (${httpStatus}): ${paystackMessage}`);
    this.name = 'PaystackApiError';
    this.paystackMessage = paystackMessage;
    this.httpStatus = httpStatus;
    this.raw = raw;
    this.kind = kind ?? kindForStatus(httpStatus);
  }
}

const kindForStatus = (httpStatus: number): PaystackFailureKind => {
  if (httpStatus === 429) return 'rate_limited';
  if (httpStatus >= 500) return 'server';
  if (httpStatus === 0) return 'network';
  return 'rejected';
};

// True when a WRITE that failed this way may still have happened at
// Paystack: it got the request (or may have) but we never saw a clear
// answer. A rejection or a rate limit means it didn't act.
export const isUncertainPaystackFailure = (err: unknown): boolean =>
  err instanceof PaystackApiError && (err.kind === 'timeout' || err.kind === 'server' || err.kind === 'network');

interface PaystackEnvelope<T> {
  status: boolean;
  message: string;
  data: T;
  meta?: { total?: number; page?: number; pageCount?: number; perPage?: number };
}

// ─────────────────────────────────────────
//  TIMEOUT AND RETRIES (payments release 1)
//
//  Every call gives up after PAYSTACK_TIMEOUT_MS (default 20 seconds):
//  Node's own fetch has no overall limit, so a stalled Paystack used to hold
//  a request open for minutes. A READ (GET) that times out, hits a network
//  error, a 429 or a 5xx is retried, twice, after PAYSTACK_RETRY_DELAY_MS
//  and three times that (a 429's Retry-After is honoured, up to 5 seconds):
//  reading twice can't charge anyone. A WRITE is never retried here: a
//  retried initialize could be refused as a duplicate reference, and a
//  retried create-subscription could charge twice. Its caller decides what
//  an uncertain outcome means (isUncertainPaystackFailure).
// ─────────────────────────────────────────
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_RETRY_DELAY_MS = 500;
const MAX_RETRY_AFTER_MS = 5_000;
const READ_RETRIES = 2;

const positiveIntFromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const isTimeoutError = (err: unknown): boolean =>
  err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');

const paystackRequestOnce = async <T>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: Record<string, unknown>
): Promise<{ data: T; meta?: PaystackEnvelope<T>['meta'] }> => {
  let response: Response;
  try {
    response = await fetch(`${PAYSTACK_BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(positiveIntFromEnv('PAYSTACK_TIMEOUT_MS', DEFAULT_TIMEOUT_MS)),
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch (networkError) {
    const reason = networkError instanceof Error ? networkError.message : 'Unknown network error';
    if (isTimeoutError(networkError)) {
      throw new PaystackApiError(`Paystack did not answer in time: ${reason}`, 0, { timeout: reason }, 'timeout');
    }
    throw new PaystackApiError(`Could not reach Paystack: ${reason}`, 0, { networkError: reason }, 'network');
  }

  // Read as text FIRST, not response.json() directly — a body can only
  // be consumed once, and a non-JSON or malformed-JSON response must
  // still have its raw text preserved on the thrown error rather than
  // being reduced to a made-up string, for the exact same "store what
  // actually came back" reason as the parsed-JSON case below.
  let rawText: string;
  try {
    rawText = await response.text();
  } catch (readError) {
    const reason = readError instanceof Error ? readError.message : 'Unknown read error';
    throw new PaystackApiError(`Paystack's answer was cut off: ${reason}`, response.status, { readError: reason }, isTimeoutError(readError) ? 'timeout' : 'network');
  }
  let json: PaystackEnvelope<T> | null = null;
  try {
    json = JSON.parse(rawText) as PaystackEnvelope<T>;
  } catch {
    json = null;
  }

  if (!response.ok || !json || !json.status) {
    const error = new PaystackApiError(
      json?.message || 'Unknown Paystack error',
      response.status,
      json ?? { nonJsonBody: rawText }
    );
    const retryAfter = Number(response.headers.get('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      (error as PaystackApiError & { retryAfterMs?: number }).retryAfterMs = Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS);
    }
    throw error;
  }

  return { data: json.data, ...(json.meta !== undefined && { meta: json.meta }) };
};

const isRetryableRead = (err: unknown): boolean =>
  err instanceof PaystackApiError && err.kind !== 'rejected';

const paystackRequestWithMeta = async <T>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: Record<string, unknown>
): Promise<{ data: T; meta?: PaystackEnvelope<T>['meta'] }> => {
  const retries = method === 'GET' ? READ_RETRIES : 0;
  const baseDelay = positiveIntFromEnv('PAYSTACK_RETRY_DELAY_MS', DEFAULT_RETRY_DELAY_MS);
  for (let attempt = 0; ; attempt++) {
    try {
      return await paystackRequestOnce<T>(method, path, body);
    } catch (err) {
      if (attempt >= retries || !isRetryableRead(err)) throw err;
      const retryAfterMs = (err as { retryAfterMs?: number }).retryAfterMs;
      await sleep(retryAfterMs ?? baseDelay * (attempt === 0 ? 1 : 3));
    }
  }
};

const paystackRequest = async <T>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: Record<string, unknown>
): Promise<T> => (await paystackRequestWithMeta<T>(method, path, body)).data;

// Turns whatever a paystackClient.* call threw into one shape for
// logging and for a PaymentLedgerEntry.payload — every subscription
// and ticketing call site that initiates a charge and can fail
// synchronously should route its catch block through this rather than
// re-deriving `err instanceof PaystackApiError ? ... : ...` itself.
// `isPaystackRejection: false` means Paystack was never actually
// reached with a bad request — e.g. subscription-plans.config.ts's
// getPlanCode throwing because a plan-code env var isn't set. That is
// a server misconfiguration, not a rejected charge, and callers should
// treat it as a 500, not a 422: no tenant input or retry fixes it.
export interface PaystackFailureDescription {
  isPaystackRejection: boolean;
  // Payments release 1: what kind of failure (see PaystackFailureKind),
  // or 'config' when Paystack was never reached (a missing plan code).
  // `isPaystackRejection` stays true for every PaystackApiError, as
  // before, so ticketing's callers read it unchanged.
  kind: PaystackFailureKind | 'config';
  // Paystack's own message (or the JS error's message) — short enough
  // to log inline and, when isPaystackRejection is true, usually safe
  // enough to surface to the tenant too (same paystackMessage
  // passthrough this codebase already uses elsewhere, e.g.
  // payment-account.service.ts's 422s).
  summary: string;
  // The full raw material for the ledger: Paystack's response body
  // (plus its HTTP status) for a real rejection, or the JS error's own
  // message/stack when it never got that far.
  raw: unknown;
}

export const describePaystackFailure = (err: unknown): PaystackFailureDescription => {
  if (err instanceof PaystackApiError) {
    return {
      isPaystackRejection: true,
      kind: err.kind,
      summary: err.paystackMessage,
      raw: { httpStatus: err.httpStatus, kind: err.kind, body: err.raw },
    };
  }
  const summary = err instanceof Error ? err.message : String(err);
  return {
    isPaystackRejection: false,
    kind: 'config',
    summary,
    raw: { message: summary, stack: err instanceof Error ? err.stack : undefined },
  };
};

// ─────────────────────────────────────────
//  TRANSACTIONS
// ─────────────────────────────────────────

interface PaystackTransactionInitializeData {
  authorization_url: string;
  access_code: string;
  reference: string;
}

export interface InitializeTransactionParams {
  email: string;
  // Integer cents — Paystack's `amount` field is already denominated in
  // the smallest unit of the currency (cents for ZAR), so this is passed
  // straight through with no conversion inside this file.
  amountCents: number;
  currency?: string;
  reference?: string;
  callbackUrl?: string;
  // Which payment methods the customer may use — e.g. ['card'] for a
  // subscription charge, ['card', 'eft'] for a guest ticket purchase.
  // This client has no opinion on which; the caller (a feature not
  // built in this batch) decides based on who's paying.
  channels?: string[];
  // Split-at-source destination — the organiser's subaccount code. Left
  // entirely optional/generic here; how a specific commission amount
  // gets translated into subaccount/transactionChargeCents/bearer is a
  // ticketing decision, not this client's.
  subaccount?: string;
  transactionChargeCents?: number;
  bearer?: 'account' | 'subaccount';
  // A Paystack Plan code — passed by the Subscription Billing batch's
  // subscribe flow to turn a one-off checkout into the first charge of
  // a recurring subscription (Paystack creates the Subscription object
  // automatically on success and reports it via a subscription.create
  // webhook). This client has no opinion on what a plan is; it just
  // forwards the code.
  plan?: string;
  metadata?: Record<string, unknown>;
}

export interface InitializeTransactionResult {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export const initializeTransaction = async (
  params: InitializeTransactionParams
): Promise<InitializeTransactionResult> => {
  const data = await paystackRequest<PaystackTransactionInitializeData>('POST', '/transaction/initialize', {
    email: params.email,
    amount: params.amountCents,
    currency: params.currency ?? 'ZAR',
    ...(params.reference !== undefined && { reference: params.reference }),
    ...(params.callbackUrl !== undefined && { callback_url: params.callbackUrl }),
    ...(params.channels !== undefined && { channels: params.channels }),
    ...(params.subaccount !== undefined && { subaccount: params.subaccount }),
    ...(params.transactionChargeCents !== undefined && { transaction_charge: params.transactionChargeCents }),
    ...(params.bearer !== undefined && { bearer: params.bearer }),
    ...(params.plan !== undefined && { plan: params.plan }),
    ...(params.metadata !== undefined && { metadata: params.metadata }),
  });

  return {
    authorizationUrl: data.authorization_url,
    accessCode: data.access_code,
    reference: data.reference,
  };
};

interface PaystackTransactionVerifyData {
  reference: string;
  status: string;
  amount: number;
  currency: string;
  gateway_response: string;
  paid_at: string | null;
  channel: string | null;
  customer?: { email?: string };
  authorization?: { authorization_code?: string };
  [key: string]: unknown;
}

export interface VerifyTransactionResult {
  // Paystack's own transaction id (payments release 1), as a string.
  id: string | null;
  reference: string;
  status: string;
  amountCents: number;
  currency: string;
  gatewayResponse: string;
  paidAt: string | null;
  channel: string | null;
  customerEmail: string | null;
  authorizationCode: string | null;
  // The full, verbatim Paystack payload — callers store this straight
  // into PaymentLedgerEntry.payload rather than reconstructing it later.
  raw: PaystackTransactionVerifyData;
}

export const verifyTransaction = async (reference: string): Promise<VerifyTransactionResult> => {
  const data = await paystackRequest<PaystackTransactionVerifyData>(
    'GET',
    `/transaction/verify/${encodeURIComponent(reference)}`
  );

  return {
    id: data['id'] !== undefined && data['id'] !== null ? String(data['id']) : null,
    reference: data.reference,
    status: data.status,
    amountCents: data.amount,
    currency: data.currency,
    gatewayResponse: data.gateway_response,
    paidAt: data.paid_at ?? null,
    channel: data.channel ?? null,
    customerEmail: data.customer?.email ?? null,
    authorizationCode: data.authorization?.authorization_code ?? null,
    raw: data,
  };
};

// ─────────────────────────────────────────
//  SUBACCOUNTS
// ─────────────────────────────────────────

interface PaystackSubaccountData {
  subaccount_code: string;
  business_name: string;
  settlement_bank: string;
  account_number: string;
  active: boolean;
  percentage_charge: number;
  [key: string]: unknown;
}

export interface CreateSubaccountParams {
  businessName: string;
  // Bank code, not a human-readable bank name — from listBanks() below.
  settlementBank: string;
  accountNumber: string;
  // The subaccount's OWN default split — set to 0 so the subaccount
  // receives 100% of whatever is routed to it by default. Per-ticket
  // splitting (routing exactly the ticket price to the subaccount and
  // the commission + Paystack fee to the platform) is done per
  // transaction via transactionChargeCents/bearer on
  // initializeTransaction, not via this default — that computation
  // belongs to ticketing, not this client.
  percentageCharge?: number;
  description?: string;
  primaryContactEmail?: string;
  primaryContactName?: string;
  primaryContactPhone?: string;
}

export interface SubaccountResult {
  subaccountCode: string;
  businessName: string;
  settlementBank: string;
  accountNumber: string;
  active: boolean;
  raw: PaystackSubaccountData;
}

const toSubaccountResult = (data: PaystackSubaccountData): SubaccountResult => ({
  subaccountCode: data.subaccount_code,
  businessName: data.business_name,
  settlementBank: data.settlement_bank,
  accountNumber: data.account_number,
  active: data.active,
  raw: data,
});

export const createSubaccount = async (params: CreateSubaccountParams): Promise<SubaccountResult> => {
  const data = await paystackRequest<PaystackSubaccountData>('POST', '/subaccount', {
    business_name: params.businessName,
    settlement_bank: params.settlementBank,
    account_number: params.accountNumber,
    percentage_charge: params.percentageCharge ?? 0,
    ...(params.description !== undefined && { description: params.description }),
    ...(params.primaryContactEmail !== undefined && { primary_contact_email: params.primaryContactEmail }),
    ...(params.primaryContactName !== undefined && { primary_contact_name: params.primaryContactName }),
    ...(params.primaryContactPhone !== undefined && { primary_contact_phone: params.primaryContactPhone }),
  });

  return toSubaccountResult(data);
};

export const updateSubaccount = async (
  subaccountCode: string,
  params: Partial<CreateSubaccountParams> & { active?: boolean }
): Promise<SubaccountResult> => {
  const data = await paystackRequest<PaystackSubaccountData>('PUT', `/subaccount/${encodeURIComponent(subaccountCode)}`, {
    ...(params.businessName !== undefined && { business_name: params.businessName }),
    ...(params.settlementBank !== undefined && { settlement_bank: params.settlementBank }),
    ...(params.accountNumber !== undefined && { account_number: params.accountNumber }),
    ...(params.percentageCharge !== undefined && { percentage_charge: params.percentageCharge }),
    ...(params.description !== undefined && { description: params.description }),
    ...(params.primaryContactEmail !== undefined && { primary_contact_email: params.primaryContactEmail }),
    ...(params.primaryContactName !== undefined && { primary_contact_name: params.primaryContactName }),
    ...(params.primaryContactPhone !== undefined && { primary_contact_phone: params.primaryContactPhone }),
    ...(params.active !== undefined && { active: params.active }),
  });

  return toSubaccountResult(data);
};

// The integration's subaccounts, newest first, a page at a time (a read:
// retried like every GET). Used to make subaccount creation safe to retry
// (payment-account.service.ts): Paystack takes no idempotency key on
// POST /subaccount, so a creation with no clear answer is looked for by the
// marker written into its description before another is made.
export interface ListedSubaccount {
  subaccountCode: string;
  description: string | null;
  active: boolean;
  settlementBank: string;
  accountNumber: string;
  businessName: string;
}

export const listSubaccounts = async (params: { page?: number; perPage?: number } = {}): Promise<{ items: ListedSubaccount[]; pageCount: number }> => {
  const query = new URLSearchParams({ perPage: String(params.perPage ?? 100), page: String(params.page ?? 1) });
  const { data, meta } = await paystackRequestWithMeta<PaystackSubaccountData[]>('GET', `/subaccount?${query.toString()}`);
  return {
    items: data.map((row) => ({
      subaccountCode: row.subaccount_code,
      description: typeof row['description'] === 'string' ? (row['description'] as string) : null,
      active: row.active,
      settlementBank: row.settlement_bank,
      accountNumber: row.account_number,
      businessName: row.business_name,
    })),
    pageCount: meta?.pageCount ?? 1,
  };
};

// Used only to fill the masked-detail cache for subaccounts that existed
// before EventGenie stored a last-four fragment. Normal status reads stay
// local after that one refresh; this is not a Paystack dependency on every
// organiser page load.
export const getSubaccount = async (subaccountCode: string): Promise<SubaccountResult> => {
  const data = await paystackRequest<PaystackSubaccountData>(
    'GET',
    `/subaccount/${encodeURIComponent(subaccountCode)}`
  );
  return toSubaccountResult(data);
};

// ─────────────────────────────────────────
//  BANKS
//
//  Needed so a tenant admin's onboarding form can offer a bank picker —
//  without a bank CODE (not a name) there is no valid `settlementBank`
//  to submit at all. Not explicitly requested by name in the task
//  prompt, but without it the submit/update endpoints below are
//  unusable in practice; flagged in the report rather than assumed.
// ─────────────────────────────────────────

interface PaystackBankData {
  name: string;
  code: string;
  [key: string]: unknown;
}

export interface PaystackBank {
  name: string;
  code: string;
}

export const listBanks = async (params?: { country?: string; currency?: string }): Promise<PaystackBank[]> => {
  const query = new URLSearchParams({
    country: params?.country ?? 'south africa',
    currency: params?.currency ?? 'ZAR',
  });

  const data = await paystackRequest<PaystackBankData[]>('GET', `/bank?${query.toString()}`);
  return data.map((bank) => ({ name: bank.name, code: bank.code }));
};

// ─────────────────────────────────────────
//  WEBHOOK SIGNATURE VERIFICATION
//
//  Paystack sends an HMAC-SHA512 of the RAW request body, hex-encoded,
//  in the x-paystack-signature header — keyed with the SECRET key.
//  There is no separate webhook secret to go looking for. Must be
//  computed over the exact bytes Paystack sent, not a re-serialised
//  JSON.stringify(req.body) (key order/whitespace could differ and
//  silently break every signature) — see raw-body.middleware.ts for how
//  the raw buffer is preserved through Express's JSON parser.
// ─────────────────────────────────────────

export const verifyWebhookSignature = (
  rawBody: Buffer | string,
  signatureHeader: string | string[] | undefined
): boolean => {
  if (!signatureHeader || Array.isArray(signatureHeader)) return false;

  const expected = crypto.createHmac('sha512', SECRET_KEY).update(rawBody).digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(signatureHeader, 'utf8');

  // timingSafeEqual throws on mismatched lengths rather than returning
  // false, so that has to be checked first — a length mismatch is
  // itself a definitive "not equal", not an error condition.
  if (expectedBuf.length !== receivedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
};

// ─────────────────────────────────────────
//  PLANS
//
//  A Plan is Paystack's own recurring-billing template (amount,
//  interval, currency) — created once per environment (see
//  prisma/create-subscription-plans.ts, run manually) and referenced
//  thereafter by plan code from configuration
//  (subscription-plans.config.ts). This client only knows how to create
//  and list them; it has no opinion on whether that happens once at
//  setup time or is re-run idempotently — that decision, and why, lives
//  in the Subscription Billing batch report.
// ─────────────────────────────────────────

interface PaystackPlanData {
  plan_code: string;
  name: string;
  amount: number;
  interval: string;
  currency: string;
  [key: string]: unknown;
}

export interface CreatePlanParams {
  name: string;
  amountCents: number;
  // Paystack's own interval vocabulary (per their current docs: daily,
  // weekly, monthly, quarterly, annually) — passed through verbatim
  // rather than re-typed as a narrower union, since this client has no
  // opinion on which intervals a caller uses.
  interval: string;
  currency?: string;
  description?: string;
}

export interface PaystackPlan {
  planCode: string;
  name: string;
  amountCents: number;
  interval: string;
  currency: string;
}

const toPlan = (data: PaystackPlanData): PaystackPlan => ({
  planCode: data.plan_code,
  name: data.name,
  amountCents: data.amount,
  interval: data.interval,
  currency: data.currency,
});

export const createPlan = async (params: CreatePlanParams): Promise<PaystackPlan> => {
  const data = await paystackRequest<PaystackPlanData>('POST', '/plan', {
    name: params.name,
    amount: params.amountCents,
    interval: params.interval,
    currency: params.currency ?? 'ZAR',
    ...(params.description !== undefined && { description: params.description }),
  });
  return toPlan(data);
};

export const listPlans = async (): Promise<PaystackPlan[]> => {
  const data = await paystackRequest<PaystackPlanData[]>('GET', '/plan?perPage=100');
  return data.map(toPlan);
};

// ─────────────────────────────────────────
//  SUBSCRIPTIONS
//
//  Paystack owns the renewal schedule entirely — this client only ever
//  creates or disables a subscription in reaction to a tenant's own
//  request; it never runs on a timer. See subscription.service.ts.
// ─────────────────────────────────────────

// Paystack is NOT consistent about this shape across endpoints, unlike
// most of its other resources — confirmed against the real test API
// while building this batch, not assumed from docs. POST /subscription
// (create) returns customer/plan/authorization as BARE NUMERIC IDS
// (e.g. "customer": 399123022), while GET /subscription/:code and the
// subscription.create WEBHOOK both return the fuller nested objects
// ("customer": { "customer_code": "CUS_...", "email": "..." }). toSubscription
// below handles both, extracting what it can and leaving a field null
// only when a bare id genuinely has nothing else to read.
interface PaystackSubscriptionData {
  subscription_code: string;
  email_token: string;
  next_payment_date: string;
  status: string;
  customer: { customer_code: string; email: string } | number;
  plan: { plan_code: string } | string | number;
  authorization?: {
    authorization_code: string;
    last4: string;
    card_type: string;
    exp_month: string;
    exp_year: string;
    // Whether Paystack can charge it again without the customer
    // (fix/payments-go-live: a plan change charges only a reusable one).
    reusable?: boolean;
  } | number;
  [key: string]: unknown;
}

export interface CreateSubscriptionParams {
  // The customer to subscribe — Paystack accepts either the numeric
  // customer id or the customer_code; this client always passes the
  // code, since that's the only one callers ever have on hand (never
  // the numeric id, which this codebase doesn't store).
  customerCode: string;
  planCode: string;
  // Which saved card to charge — omitted lets Paystack pick the
  // customer's most recent reusable authorization, per their own
  // documented default. Passed explicitly whenever the caller already
  // knows which one (e.g. reusing the card from an existing
  // subscription for an upgrade).
  authorizationCode?: string;
}

export interface PaystackSubscription {
  subscriptionCode: string;
  emailToken: string;
  nextPaymentDate: string;
  status: string;
  // null when the response only carried a bare numeric id (POST
  // /subscription's own response — see PaystackSubscriptionData's
  // comment) rather than the fuller nested object (GET
  // /subscription/:code and the subscription.create webhook both give
  // the real code). A caller that needs it unconditionally should read
  // it from GET /subscription/:code (getSubscription below) instead.
  customerCode: string | null;
  planCode: string | null;
  authorizationCode: string | null;
  // Paystack's `authorization.reusable`; null when it didn't say.
  authorizationReusable: boolean | null;
  cardLast4: string | null;
  // As Paystack sends it (card_type, e.g. "visa "): displayCardBrand
  // (card-brand.util.ts) before it is stored or shown.
  cardBrand: string | null;
  cardExpMonth: string | null;
  cardExpYear: string | null;
}

const toSubscription = (data: PaystackSubscriptionData): PaystackSubscription => {
  const customer = typeof data.customer === 'object' ? data.customer : null;
  const authorization = typeof data.authorization === 'object' ? data.authorization : null;
  const planCode = typeof data.plan === 'string' ? data.plan : typeof data.plan === 'object' ? data.plan.plan_code : null;

  return {
    subscriptionCode: data.subscription_code,
    emailToken: data.email_token,
    nextPaymentDate: data.next_payment_date,
    status: data.status,
    customerCode: customer?.customer_code ?? null,
    planCode,
    authorizationCode: authorization?.authorization_code ?? null,
    authorizationReusable: typeof authorization?.reusable === 'boolean' ? authorization.reusable : null,
    cardLast4: authorization?.last4 ?? null,
    cardBrand: authorization?.card_type ?? null,
    cardExpMonth: authorization?.exp_month ?? null,
    cardExpYear: authorization?.exp_year ?? null,
  };
};

// Used for an upgrade that reuses an existing saved card — the tenant
// has already authorised a card via a prior Initialize Transaction, so
// this charges it immediately for the new plan with no checkout
// redirect. NOT used for a tenant's first-ever subscribe, which goes
// through initializeTransaction with a `plan` param instead (that's
// the only way to collect a NEW card — see subscription.service.ts).
export const createSubscription = async (params: CreateSubscriptionParams): Promise<PaystackSubscription> => {
  const data = await paystackRequest<PaystackSubscriptionData>('POST', '/subscription', {
    customer: params.customerCode,
    plan: params.planCode,
    ...(params.authorizationCode !== undefined && { authorization: params.authorizationCode }),
  });
  return toSubscription(data);
};

// Paystack requires BOTH the subscription code and its email_token to
// disable a subscription (a deliberate anti-tamper pairing — knowing
// the code alone isn't enough to cancel someone else's subscription).
export const disableSubscription = async (subscriptionCode: string, emailToken: string): Promise<void> => {
  await paystackRequest<{ status: boolean }>('POST', '/subscription/disable', {
    code: subscriptionCode,
    token: emailToken,
  });
};

// Fetches the CURRENT authoritative state of a subscription — used
// after a renewal's charge.success to learn the fresh next_payment_date,
// which that webhook event does not itself carry (only
// subscription.create does, and Paystack does not resend that event on
// each renewal — see subscription.service.ts's own comment on this).
// Never used to compute a period end ourselves; only to read the one
// Paystack already computed.
export const getSubscription = async (subscriptionCode: string): Promise<PaystackSubscription> => {
  const data = await paystackRequest<PaystackSubscriptionData>('GET', `/subscription/${encodeURIComponent(subscriptionCode)}`);
  return toSubscription(data);
};

interface PaystackManageLinkData {
  link: string;
}

// "Generate Update Subscription Link" — the one Paystack-native way to
// let a customer replace the card on an EXISTING subscription. Neither
// initializeTransaction (a fresh checkout, no subscription to attach
// to) nor createSubscription (a new subscription, i.e. a second one
// alongside the failing one) does this: this returns a hosted Paystack
// page, scoped to this one subscription, where Paystack captures the
// new card and swaps it in as the subscription's authorization —
// nothing about the card ever reaches this backend.
export const generateSubscriptionManageLink = async (subscriptionCode: string): Promise<string> => {
  const data = await paystackRequest<PaystackManageLinkData>(
    'GET',
    `/subscription/${encodeURIComponent(subscriptionCode)}/manage/link`
  );
  return data.link;
};

// ─────────────────────────────────────────
//  CUSTOMER'S SUBSCRIPTIONS (payments release 1)
//
//  Fetch Customer returns the customer's subscriptions alongside it. Used by
//  the subscription sync and the verify fallback to find a subscription
//  whose subscription.create webhook never arrived (a plan change with no
//  clear answer, a delayed webhook). Each entry's plan is read whichever
//  shape it comes in (object, code or bare id), like toSubscription above;
//  a caller that needs a definite plan code reads the subscription itself.
// ─────────────────────────────────────────
interface PaystackCustomerData {
  customer_code: string;
  email: string;
  subscriptions?: PaystackSubscriptionData[];
  [key: string]: unknown;
}

export interface PaystackCustomerSubscriptions {
  customerCode: string;
  email: string;
  subscriptions: PaystackSubscription[];
}

export const getCustomerSubscriptions = async (customerCode: string): Promise<PaystackCustomerSubscriptions> => {
  const data = await paystackRequest<PaystackCustomerData>('GET', `/customer/${encodeURIComponent(customerCode)}`);
  return {
    customerCode: data.customer_code,
    email: data.email,
    subscriptions: (data.subscriptions ?? []).map(toSubscription),
  };
};

// ─────────────────────────────────────────
//  LISTS FOR RECONCILIATION (payments release 1)
//
//  Read-only, paged. `from`/`to` are ISO instants. Every page is read until
//  Paystack says there are no more (meta.pageCount), with a hard ceiling so
//  a misbehaving answer can't loop forever.
// ─────────────────────────────────────────
const MAX_PAGES = 50;
const PER_PAGE = 100;

const listAllPages = async <T>(path: string, params: Record<string, string>): Promise<T[]> => {
  const all: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({ ...params, perPage: String(PER_PAGE), page: String(page) });
    const { data, meta } = await paystackRequestWithMeta<T[]>('GET', `${path}?${query.toString()}`);
    all.push(...(data ?? []));
    const pageCount = meta?.pageCount;
    if (!data || data.length < PER_PAGE || (pageCount !== undefined && page >= pageCount)) break;
  }
  return all;
};

export interface PaystackListedTransaction {
  id: string;
  reference: string;
  status: string;
  amountCents: number;
  currency: string;
  paidAt: string | null;
  createdAt: string | null;
  // Paystack's fee on it, in cents, when listed (ticket sales: e-velope's net).
  feesCents: number | null;
  // Paystack's whole row, for what only some rows carry (the card-update
  // verification charge's metadata: card-verification.util.ts).
  raw: Record<string, unknown>;
}

interface PaystackListedTransactionData {
  id: number | string;
  reference: string;
  status: string;
  amount: number;
  currency: string;
  paid_at?: string | null;
  paidAt?: string | null;
  created_at?: string | null;
  createdAt?: string | null;
  fees?: number | null;
}

export const listTransactions = async (params: { from: string; to: string }): Promise<PaystackListedTransaction[]> => {
  const rows = await listAllPages<PaystackListedTransactionData>('/transaction', { from: params.from, to: params.to });
  return rows.map((row) => ({
    id: String(row.id),
    reference: row.reference,
    status: row.status,
    amountCents: row.amount,
    currency: row.currency,
    paidAt: row.paid_at ?? row.paidAt ?? null,
    createdAt: row.created_at ?? row.createdAt ?? null,
    feesCents: typeof row.fees === 'number' ? row.fees : null,
    raw: row as unknown as Record<string, unknown>,
  }));
};

export interface PaystackListedRefund {
  id: string;
  transactionReference: string | null;
  transactionId: string | null;
  status: string;
  amountCents: number;
  currency: string;
  // Paystack's whole row (its merchant_note marks a card-update verification
  // refund: card-verification.util.ts).
  raw: Record<string, unknown>;
}

interface PaystackListedRefundData {
  id: number | string;
  transaction?: number | string | { id?: number | string; reference?: string };
  transaction_reference?: string;
  status: string;
  amount: number;
  currency: string;
}

export const listRefunds = async (params: { from: string; to: string }): Promise<PaystackListedRefund[]> => {
  const rows = await listAllPages<PaystackListedRefundData>('/refund', { from: params.from, to: params.to });
  return rows.map((row) => {
    const transaction = row.transaction;
    const transactionObject = transaction && typeof transaction === 'object' ? transaction : null;
    return {
      id: String(row.id),
      transactionReference: row.transaction_reference ?? transactionObject?.reference ?? null,
      transactionId:
        transactionObject?.id !== undefined
          ? String(transactionObject.id)
          : typeof transaction === 'number' || typeof transaction === 'string'
            ? String(transaction)
            : null,
      status: row.status,
      amountCents: row.amount,
      currency: row.currency,
      raw: row as unknown as Record<string, unknown>,
    };
  });
};

export interface PaystackListedSettlement {
  id: string;
  status: string;
  totalAmountCents: number;
  settledAt: string | null;
}

interface PaystackListedSettlementData {
  id: number | string;
  status: string;
  total_amount?: number;
  effective_amount?: number;
  settlement_date?: string | null;
  settled_by?: string | null;
}

export const listSettlements = async (params: { from: string; to: string }): Promise<PaystackListedSettlement[]> => {
  const rows = await listAllPages<PaystackListedSettlementData>('/settlement', { from: params.from, to: params.to });
  return rows.map((row) => ({
    id: String(row.id),
    status: row.status,
    totalAmountCents: row.total_amount ?? row.effective_amount ?? 0,
    settledAt: row.settlement_date ?? null,
  }));
};

// ─────────────────────────────────────────
//  KEY MODE (payments release 1)
//
//  Production must take real money and nothing else may: STORAGE_ENV=prod
//  (the one environment name every server must already have, see
//  upload-folders.ts) requires live keys (sk_live_, pk_live_); dev and
//  staging require test keys (sk_test_, pk_test_). Called by server.ts at
//  startup, beside assertStorageEnvValid, so a wrong key stops the deploy
//  before it binds a port. Never logs a key.
// ─────────────────────────────────────────
export const assertPaystackKeyMode = (
  env: { STORAGE_ENV?: string; PAYSTACK_SECRET_KEY?: string; PAYSTACK_PUBLIC_KEY?: string } = process.env
): void => {
  const live = env.STORAGE_ENV === 'prod';
  const secretPrefix = live ? 'sk_live_' : 'sk_test_';
  const publicPrefix = live ? 'pk_live_' : 'pk_test_';
  const where = live ? 'production (STORAGE_ENV=prod)' : `a non-production environment (STORAGE_ENV=${env.STORAGE_ENV ?? 'unset'})`;
  if (!env.PAYSTACK_SECRET_KEY?.startsWith(secretPrefix)) {
    throw new Error(`PAYSTACK_SECRET_KEY must be a ${live ? 'live' : 'test'} key (${secretPrefix}…) in ${where}.`);
  }
  if (env.PAYSTACK_PUBLIC_KEY && !env.PAYSTACK_PUBLIC_KEY.startsWith(publicPrefix)) {
    throw new Error(`PAYSTACK_PUBLIC_KEY must be a ${live ? 'live' : 'test'} key (${publicPrefix}…) in ${where}.`);
  }
};
