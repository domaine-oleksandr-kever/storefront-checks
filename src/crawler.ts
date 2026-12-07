/**
 * Shopify "Crawler access" signature (Web Bot Auth): three request headers a store admin issues for
 * one connected domain. They are sent only to the store's own host, never to any other host.
 * Pure helpers apart from `installSignature` and `signedGet`, so they load without a project.
 */
import type { APIRequestContext, APIResponse, BrowserContext, Request, Response } from "@playwright/test";

export const SIGNATURE_AGENT = '"https://shopify.com"';
export const EXPIRY_WARNING_DAYS = 14;
export const SIGNED_REFUSAL_HINT = "signed requests were refused — check that the signature is for this domain and not expired";
const DAY_MS = 86_400_000;

/** How signed store requests are sent: re-fetched by the request client (default), or sent by the browser with the headers added (experimental). */
export type Transport = "refetch" | "browser";
export const TRANSPORTS: Transport[] = ["refetch", "browser"];
/** Overrides `crawlerSignature.transport` for one run. */
export const TRANSPORT_ENV = "STOREFRONT_SIGNATURE_TRANSPORT";
/** `off` runs unsigned on a QA engineer's machine; in CI it stops the run, and only `off-control-run` runs unsigned. */
export const SWITCH_ENV = "STOREFRONT_SIGNATURE";
export const CONTROL_RUN_VALUE = "off-control-run";

/** Config block: names of the environment variables holding the two values, an optional expiry date, and the transport. */
export type CrawlerSignatureConfig = { inputEnv: string; signatureEnv: string; expires?: string; transport?: Transport };
export type SignatureHeaders = Record<"Signature-Input" | "Signature" | "Signature-Agent", string>;

/** Thrown when the signature is configured but cannot be used; the run must stop before any page open. */
export class SignatureSetupError extends Error {}

/** Whole days from today (UTC) to the expiry date: 0 on the day itself, negative once it has passed. */
export function daysLeft(expires: string, now = Date.now()): number {
  const [y, m, d] = expires.split("-").map(Number);
  const today = new Date(now);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / DAY_MS);
}

const HEADER_PREFIX = /^(?:signature-input|signature)\s*:\s*/i;
/** `label=("component" …);param=…`: a label, a component list in parentheses, then at least one parameter. */
export const looksLikeSignatureInput = (v: string) => /^[A-Za-z][\w.*-]*=\([^()]*\)(?:\s*;\s*[A-Za-z][\w-]*=[^;]*)+$/.test(v);
/** `label=:base64:` */
export const looksLikeSignature = (v: string) => /^[A-Za-z][\w.*-]*=:[A-Za-z0-9+/_-]+={0,2}:$/.test(v);
const hasParam = (v: string, name: string) => new RegExp(`(?:^|;)\\s*${name}=`).test(v);

/** Non-secret facts about one stored value: booleans, a line count and a length bucket, never a character of it. */
export type SecretShape = {
  length: "<50" | "50-150" | ">150";
  lineCount: number;
  hadLeadingOrTrailingWhitespace: boolean;
  hadHeaderPrefix: boolean;
  hadSurroundingQuotes: boolean;
  hasExpires: boolean;
  hasCreated: boolean;
  hasKeyid: boolean;
  hasTag: boolean;
  looksLikeSignatureInput: boolean;
  looksLikeSignature: boolean;
};

/**
 * A stored value as it is sent: trimmed; a leading `Signature-Input:` or `Signature:` header name
 * removed (case-insensitive, colon required); one pair of matching surrounding quotes removed only
 * when what is inside is itself a well-formed value. Nothing else changes, so a correct value,
 * which never starts with a quote, passes through untouched.
 */
export function normaliseSecret(raw: string | undefined): { value: string; shape: SecretShape } {
  const original = raw ?? "";
  let value = original.trim();
  let prefix = false;
  let quotes = false;
  // Twice, because quotes can wrap a header name and a header name can precede quotes.
  for (let pass = 0; pass < 2; pass++) {
    if (HEADER_PREFIX.test(value)) {
      value = value.replace(HEADER_PREFIX, "").trim();
      prefix = true;
    }
    const q = value[0];
    if (value.length > 2 && (q === '"' || q === "'") && value.at(-1) === q) {
      const inner = value.slice(1, -1).trim();
      const bare = inner.replace(HEADER_PREFIX, "");
      if (looksLikeSignatureInput(bare) || looksLikeSignature(bare)) {
        value = inner;
        quotes = true;
      }
    }
  }
  const n = value.length;
  return {
    value,
    shape: {
      length: n < 50 ? "<50" : n <= 150 ? "50-150" : ">150",
      lineCount: value ? value.split(/\r\n|\r|\n/).length : 0,
      hadLeadingOrTrailingWhitespace: original.trim() !== original,
      hadHeaderPrefix: prefix,
      hadSurroundingQuotes: quotes,
      hasExpires: hasParam(value, "expires"),
      hasCreated: hasParam(value, "created"),
      hasKeyid: hasParam(value, "keyid"),
      hasTag: hasParam(value, "tag"),
      looksLikeSignatureInput: looksLikeSignatureInput(value),
      looksLikeSignature: looksLikeSignature(value),
    },
  };
}

/** Shape facts of both values; `possiblySwapped` when the input variable holds a Signature and the other a Signature-Input. */
export type SignatureShape = { input: SecretShape; signature: SecretShape; possiblySwapped: boolean };
export function signatureShape(config: CrawlerSignatureConfig, env: NodeJS.ProcessEnv = process.env): SignatureShape {
  const input = normaliseSecret(env[config.inputEnv]).shape;
  const signature = normaliseSecret(env[config.signatureEnv]).shape;
  return { input, signature, possiblySwapped: input.looksLikeSignature && signature.looksLikeSignatureInput };
}

/** One log line per value, booleans and counts only. */
export function shapeLines(shape: SignatureShape, config: CrawlerSignatureConfig): string[] {
  const yn = (b: boolean) => (b ? "yes" : "no");
  const line = (name: string, s: SecretShape) =>
    `${name}: length ${s.length}, ${s.lineCount} line${s.lineCount === 1 ? "" : "s"}, expires ${yn(s.hasExpires)}, created ${yn(s.hasCreated)}, keyid ${yn(s.hasKeyid)}, tag ${yn(s.hasTag)}, looks like a Signature-Input ${yn(s.looksLikeSignatureInput)}, looks like a Signature ${yn(s.looksLikeSignature)}, surrounding quotes removed ${yn(s.hadSurroundingQuotes)}, header name removed ${yn(s.hadHeaderPrefix)}, whitespace trimmed ${yn(s.hadLeadingOrTrailingWhitespace)}`;
  return [line(config.inputEnv, shape.input), line(config.signatureEnv, shape.signature), `possibly swapped: ${yn(shape.possiblySwapped)}`];
}

/**
 * The `expires=` parameter of a Signature-Input value (unix seconds), or null when it is absent or
 * implausible. Read after normalising, as a parameter anywhere in the value, whatever follows it.
 */
export function signatureInputExpiry(input: string | undefined): number | null {
  const match = normaliseSecret(input).value.match(/(?:^|;)\s*expires=(\d+)/);
  const seconds = match ? Number(match[1]) : NaN;
  return seconds > 946_684_800 && seconds < 7_258_118_400 ? seconds * 1000 : null;
}

/** The `created=` parameter (unix seconds, as milliseconds), or null. */
export function signatureInputCreated(input: string | undefined): number | null {
  const match = normaliseSecret(input).value.match(/(?:^|;)\s*created=(\d+)/);
  const seconds = match ? Number(match[1]) : NaN;
  return seconds > 946_684_800 && seconds < 7_258_118_400 ? seconds * 1000 : null;
}

/** Why a configured signature is not sent: decided once per run by `unsignedReason`. */
export type UnsignedReason = "switched off" | "local run, unsigned" | "switched off in CI" | "control run, unsigned" | "unknown switch value";
/** The values of SWITCH_ENV a CI run accepts; unset or empty means signed. */
export const CI_SWITCH_VALUES = ["off-control-run"] as const;

/**
 * Whether a configured signature is left out of this run, and why; null when it is used (or the
 * setup check stops the run). The switch is read first, so it wins over the variables.
 */
export function unsignedReason(config: Pick<CrawlerSignatureConfig, "inputEnv" | "signatureEnv"> | null | undefined, environment: "ci" | "local", env: NodeJS.ProcessEnv = process.env): UnsignedReason | null {
  if (!config) return null;
  const sw = env[SWITCH_ENV]?.trim().toLowerCase();
  if (environment === "ci") {
    if (sw === "off") return "switched off in CI";
    if (sw === CONTROL_RUN_VALUE) return "control run, unsigned";
    return sw ? "unknown switch value" : null;
  }
  if (sw === "off" || sw === CONTROL_RUN_VALUE) return "switched off";
  // Only both absent means "nothing set up here"; one of the two is a half-done setup and stays an error.
  const present = [config.inputEnv, config.signatureEnv].filter((name) => normaliseSecret(env[name]).value);
  return present.length === 0 ? "local run, unsigned" : null;
}

export type SignatureState = "not configured" | UnsignedReason | "in use" | "expires soon" | "expired" | "secret missing" | "values swapped" | "several lines" | "expiry unknown";
/** What the summary and results.json say about the signature; never holds a value. */
export type SignatureStatus = {
  state: SignatureState;
  /** UTC date, YYYY-MM-DD. */
  expires: string | null;
  source: "signature" | "config" | null;
  /** Names of the environment variables that are not set or empty, or, for "several lines", that hold more than one line. */
  missing: string[];
  /** Whole days left; set when the state is "expires soon". */
  daysLeft?: number;
  /** Set whenever a signature is configured and not switched off. */
  transport?: Transport;
  shape?: SignatureShape;
  /** UTC date the signature was created, from its `created=` parameter, or null. */
  created?: string | null;
  /** For "expiry unknown": what the shape facts suggest. */
  hint?: string;
};

/** What to check when no expiry can be read, from the shape of the Signature-Input value. */
export function expiryHint(s: SecretShape): string {
  if (!s.looksLikeSignatureInput && s.looksLikeSignature) return "the Signature-Input secret holds a value shaped like a Signature — check which value went into which secret";
  if (!s.hasExpires) return "the Signature-Input secret has no expires parameter — check that the whole value was pasted";
  if (!s.looksLikeSignatureInput) return "the Signature-Input secret does not look like a Signature-Input value (a label, components in parentheses, then parameters) — check that the whole value was pasted";
  return "the Signature-Input secret's expires parameter is not a plausible date";
}

/** Reads the expiry from the Signature-Input value first, then from the config's `expires`. `unsigned` comes from `unsignedReason`. */
export function signatureStatus(config: CrawlerSignatureConfig | null | undefined, env: NodeJS.ProcessEnv = process.env, now = Date.now(), unsigned: UnsignedReason | null = null): SignatureStatus {
  if (unsigned) return { state: unsigned, expires: null, source: null, missing: [] };
  if (!config) return { state: "not configured", expires: null, source: null, missing: [] };
  const shape = signatureShape(config, env);
  const names = [config.inputEnv, config.signatureEnv];
  const missing = names.filter((name) => !normaliseSecret(env[name]).value);
  // On a swap the input variable holds the Signature, so dates come from the config only, never from the other variable.
  const fromInput = shape.possiblySwapped ? null : signatureInputExpiry(env[config.inputEnv]);
  // A config date is valid through the end of that day (UTC).
  const endsAt = fromInput ?? (config.expires ? Date.parse(`${config.expires}T00:00:00Z`) + DAY_MS : null);
  const source = fromInput !== null ? "signature" : config.expires ? "config" : null;
  const expires = fromInput !== null ? new Date(fromInput).toISOString().slice(0, 10) : (config.expires ?? null);
  const createdAt = shape.possiblySwapped ? null : signatureInputCreated(env[config.inputEnv]);
  const created = createdAt === null ? null : new Date(createdAt).toISOString().slice(0, 10);
  const base = { expires, source, missing, transport: config.transport ?? "refetch", shape, created } as const;
  if (missing.length) return { state: "secret missing", ...base };
  if (shape.possiblySwapped) return { state: "values swapped", ...base };
  const multi = names.filter((_, i) => [shape.input, shape.signature][i].lineCount > 1);
  if (multi.length) return { state: "several lines", ...base, missing: multi };
  if (endsAt === null || expires === null) return { state: "expiry unknown", ...base, hint: expiryHint(shape.input) };
  if (now >= endsAt) return { state: "expired", ...base };
  const left = Math.max(0, daysLeft(expires, now));
  return left < EXPIRY_WARNING_DAYS ? { state: "expires soon", ...base, daysLeft: left } : { state: "in use", ...base };
}

/** The status in plain words, for the summary's status line. */
export function signatureLabel(s: SignatureStatus): string {
  const days = (n: number) => (n === 0 ? "today" : `in ${n} day${n === 1 ? "" : "s"}`);
  const browser = s.transport === "browser" ? ", signed by the browser, experimental" : "";
  switch (s.state) {
    case "not configured":
      return "not configured";
    case "switched off":
      return "configured, switched off for this run";
    case "local run, unsigned":
      return "local run, unsigned (configured; its variables are not set on this machine)";
    case "switched off in CI":
      return `configured, switched off in the workflow (${SWITCH_ENV}=off is not allowed in CI)`;
    case "control run, unsigned":
      return `unsigned control run (${SWITCH_ENV}=${CONTROL_RUN_VALUE})`;
    case "unknown switch value":
      return `configured, but ${SWITCH_ENV} holds a value CI does not accept`;
    case "in use":
      return `in use, expires on ${s.expires} (UTC)${browser}`;
    case "expires soon":
      return `in use, expires ${days(s.daysLeft ?? 0)} (on ${s.expires}, UTC)${browser}`;
    case "expired":
      return `expired on ${s.expires} (UTC)`;
    case "secret missing":
      return `configured but the secret is missing (${s.missing.join(" and ")})`;
    case "values swapped":
      return "configured, but the two secrets look swapped";
    case "several lines":
      return `configured, but ${s.missing.join(" and ")} ${s.missing.length === 1 ? "holds" : "hold"} more than one line`;
    case "expiry unknown":
      return `configured, expiry unknown (${s.hint ?? "no expires parameter"})${browser}`;
  }
}

/** True when the run must stop before opening any page. */
export function signatureBlocksRun(s: SignatureStatus): boolean {
  return ["expired", "secret missing", "values swapped", "several lines", "switched off in CI", "unknown switch value"].includes(s.state);
}

/** The summary's warning when the signature expires within EXPIRY_WARNING_DAYS, else undefined. */
export function expiryWarning(s: SignatureStatus): string | undefined {
  if (s.state !== "expires soon") return undefined;
  const when = s.daysLeft === 0 ? "today" : `in ${s.daysLeft} day${s.daysLeft === 1 ? "" : "s"}`;
  return `The crawler signature expires ${when} (on ${s.expires}, UTC). Shopify does not allow renewing it: a store admin must create a new one before then, and both secrets must be replaced.`;
}

/** Why a blocked signature stops the run, in one sentence. */
export function signatureStopReason(s: SignatureStatus): string {
  if (s.state === "expired") return `the crawler signature expired on ${s.expires} (UTC); a store admin must create a new one and both secrets must be replaced`;
  if (s.state === "values swapped") return "the crawler signature's two secrets look swapped: the Signature-Input variable holds a value shaped like a Signature (label=:…:) and the Signature variable one shaped like a Signature-Input; put each value in its own secret";
  if (s.state === "several lines") return `the crawler signature secret ${s.missing.join(" and ")} ${s.missing.length === 1 ? "holds" : "hold"} more than one line, which cannot be sent as a header; store only the value, on one line`;
  if (s.state === "switched off in CI") return `the crawler signature is configured for this store and ${SWITCH_ENV}=off switched it off in the workflow; remove the switch (an unsigned control run needs ${SWITCH_ENV}=${CONTROL_RUN_VALUE})`;
  if (s.state === "unknown switch value") return `${SWITCH_ENV} holds a value CI does not accept; leave it unset (signed) or set it to ${CI_SWITCH_VALUES.join(" or ")} for an unsigned control run (${SWITCH_ENV}=off is refused in CI)`;
  return `the crawler signature is configured, but ${s.missing.join(" and ")} ${s.missing.length === 1 ? "is" : "are"} not set or empty; set ${s.missing.length === 1 ? "it" : "them"}, or remove "crawlerSignature" from the config to run unsigned`;
}

/** The three headers, or a SignatureSetupError when a variable is missing or empty, or the signature has expired. */
export function resolveSignature(config: CrawlerSignatureConfig, env: NodeJS.ProcessEnv = process.env, now = Date.now()): SignatureHeaders {
  const status = signatureStatus(config, env, now);
  if (signatureBlocksRun(status)) throw new SignatureSetupError(signatureStopReason(status));
  return { "Signature-Input": normaliseSecret(env[config.inputEnv]).value, Signature: normaliseSecret(env[config.signatureEnv]).value, "Signature-Agent": SIGNATURE_AGENT };
}

/** The two secret values as stored and as sent, longest first, for redaction; never throws. */
export function signatureSecrets(config: CrawlerSignatureConfig | null | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!config) return [];
  const forms = [config.inputEnv, config.signatureEnv].flatMap((name) => [env[name]?.trim(), normaliseSecret(env[name]).value, ...(env[name]?.split(/\r?\n/).map((l) => l.trim()) ?? [])]);
  return [...new Set(forms.filter((v): v is string => !!v && v.length > 3))].sort((a, b) => b.length - a.length);
}

/** Replaces every secret in `text`, in its raw and its JSON-escaped form (Signature-Input holds quotes). */
export function redact(text: string, secrets: string[]): string {
  for (const s of secrets) {
    for (const form of new Set([s, JSON.stringify(s).slice(1, -1)])) text = text.split(form).join("***");
  }
  return text;
}

/** Adds the hint for a refusal the store gave although the requests were signed. */
export function withSignedHint(message: string, signed: boolean): string {
  if (!signed || !/HTTP 4(03|29)|answered 4(03|29)|challenge|refused|blocked/i.test(message) || message.includes(SIGNED_REFUSAL_HINT)) return message;
  return `${message} (${SIGNED_REFUSAL_HINT})`;
}

type Signing = { headers: SignatureHeaders; configured: string; hosts: Set<string>; transport: Transport; carried: string[] };
const signing = new WeakMap<BrowserContext, Signing>();

const hostOf = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
};

/** The headers for one request from this context: the signature for the store's own host, nothing for any other. */
export function signedHeaders(context: BrowserContext, url: string): Partial<SignatureHeaders> {
  const s = signing.get(context);
  return s?.hosts.has(hostOf(url)) ? s.headers : {};
}

/** What Chromium offers, less zstd, which the request client cannot decode. */
export const ACCEPT_ENCODING = "gzip, deflate, br";
const DESTS: Record<string, string> = { stylesheet: "style", script: "script", image: "image", font: "font", media: "video", manifest: "manifest", texttrack: "track" };
const siteOf = (host: string) => host.split(".").slice(-2).join(".");

/**
 * The Sec-Fetch-* headers Chromium adds after routing, rebuilt for a request the route re-fetches.
 * `initiator` is the Referer, else the frame's URL for a subresource; a navigation without one is "none".
 * An approximation: it does not know about user activation or a script's fetch mode.
 */
export function fetchMetadata(r: { url: string; resourceType: string; navigation: boolean; mainFrame: boolean; initiator?: string }): Record<string, string> {
  const to = new URL(r.url);
  let site = "none";
  if (r.initiator) {
    try {
      const from = new URL(r.initiator);
      site = from.origin === to.origin ? "same-origin" : from.protocol === to.protocol && siteOf(from.hostname) === siteOf(to.hostname) ? "same-site" : "cross-site";
    } catch {
      // Not a URL: keep "none".
    }
  }
  if (r.navigation) return { "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-user": "?1", "sec-fetch-dest": r.mainFrame ? "document" : "iframe" };
  const cors = ["fetch", "xhr", "font", "eventsource"].includes(r.resourceType);
  return { "sec-fetch-site": site === "none" ? "same-origin" : site, "sec-fetch-mode": cors ? "cors" : "no-cors", "sec-fetch-dest": DESTS[r.resourceType] ?? "empty" };
}

/** The headers a re-fetched store request carries: the browser's own, its fetch metadata, and the signature. */
export function refetchHeaders(req: Request, own: Partial<SignatureHeaders>): Record<string, string> {
  const browser = req.headers();
  let frameUrl = "";
  let mainFrame = true;
  try {
    const frame = req.frame();
    frameUrl = frame.url();
    mainFrame = frame === frame.page().mainFrame();
  } catch {
    // No frame (service worker): treat as the page's own request.
  }
  const meta = fetchMetadata({ url: req.url(), resourceType: req.resourceType(), navigation: req.isNavigationRequest(), mainFrame, initiator: browser["referer"] ?? (req.isNavigationRequest() ? undefined : frameUrl) });
  const has = (name: string) => Object.keys(browser).some((k) => k.toLowerCase() === name);
  return { ...browser, ...Object.fromEntries(Object.entries(meta).filter(([k]) => !has(k))), "accept-encoding": ACCEPT_ENCODING, ...own };
}

const firstOf = (req: Request) => {
  let r = req;
  while (r.redirectedFrom()) r = r.redirectedFrom()!;
  return r;
};

/**
 * Whether a response was requested with the signature. With "refetch", a store-host request the
 * route fetched itself, never a redirect hop. With "browser", every hop of a chain that started on a
 * signed host, because Chromium keeps the added headers on redirects.
 */
export function servedSigned(context: BrowserContext, res: Response): boolean {
  const req = res.request();
  if (signing.get(context)?.transport === "browser") return !!signedHeaders(context, firstOf(req).url())["Signature"];
  return !!signedHeaders(context, res.url())["Signature"] && !req.redirectedFrom();
}

/** Redirect hops to a host that is not signed which carried the headers anyway ("browser" transport only): `host path`, no query. */
export function carriedHops(context: BrowserContext): string[] {
  return signing.get(context)?.carried ?? [];
}

const sameHostRedirect = (from: string, location: string | undefined) => {
  if (!location) return undefined;
  const a = new URL(from);
  const b = new URL(location, a);
  return b.pathname === a.pathname ? b.host : undefined;
};

/**
 * Signs every browser request to the configured store host, and to the host a navigation from it
 * was redirected to for the same path (the store's primary domain).
 * "refetch": store requests are fetched without following redirects, so the signed headers never
 * ride on a hop; Playwright does not route redirect hops, so the browser follows every hop unsigned.
 * "browser": the browser sends the request with the headers added. Chromium then keeps them on every
 * redirect hop, to any host, and Playwright offers no hook to stop that; such hops are recorded.
 */
export async function installSignature(context: BrowserContext, origin: string, headers: SignatureHeaders, transport: Transport = "refetch"): Promise<void> {
  const configured = new URL(origin).host;
  const hosts = new Set([configured]);
  const carried: string[] = [];
  signing.set(context, { headers, configured, hosts, transport, carried });
  if (transport === "browser") {
    context.on("request", (req) => {
      if (!req.redirectedFrom() || hosts.has(hostOf(req.url())) || !hosts.has(hostOf(firstOf(req).url()))) return;
      const u = new URL(req.url());
      carried.push(`${u.host}${u.pathname}`);
    });
    context.on("response", (res) => {
      const req = res.request();
      if (!req.isNavigationRequest() || hostOf(req.url()) !== configured) return;
      const to = sameHostRedirect(req.url(), res.headers()["location"]);
      if (to) hosts.add(to);
    });
    await context.route("**/*", async (route) => {
      const req = route.request();
      const own = signedHeaders(context, req.url());
      if (!own["Signature"]) return route.fallback();
      return route.continue({ headers: { ...(await req.allHeaders()), ...own } }).catch(() => undefined);
    });
    return;
  }
  await context.route("**/*", async (route) => {
    const req = route.request();
    const own = signedHeaders(context, req.url());
    if (!own["Signature"]) return route.fallback();
    let response;
    try {
      response = await route.fetch({ headers: refetchHeaders(req, own), maxRedirects: 0 });
    } catch {
      // The page closed or the request failed; an error thrown here would fail the test.
      return route.abort().catch(() => undefined);
    }
    const to = req.isNavigationRequest() && hostOf(req.url()) === configured ? sameHostRedirect(req.url(), response.headers()["location"]) : undefined;
    if (to) hosts.add(to);
    return route.fulfill({ response }).catch(() => undefined);
  });
}

/** A GET from a request context, following redirects itself so only store-host hops carry the signature. */
export async function signedGet(context: BrowserContext, request: APIRequestContext, url: string): Promise<APIResponse> {
  let next = url;
  for (let hop = 0; ; hop++) {
    const res = await request.get(next, { headers: signedHeaders(context, next), maxRedirects: 0 });
    const location = res.headers()["location"];
    if (res.status() < 300 || res.status() >= 400 || !location || hop === 5) return res;
    next = new URL(location, next).toString();
  }
}
