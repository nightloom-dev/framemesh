// Distinct error classes: a caller tells the failure kinds apart with `instanceof`.
// No error text carries request params or response bodies (a frame key must never reach a log line).

export class FnnError extends Error {
  override name = 'FnnError';
}

/** The node answered with a JSON-RPC `error` object. */
export class FnnRpcError extends FnnError {
  override name = 'FnnRpcError';
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(`fnn rpc error ${code}: ${message}`);
    this.code = code;
    this.data = data;
  }
}

/** HTTP status other than 200. */
export class FnnHttpError extends FnnError {
  override name = 'FnnHttpError';
  readonly status: number;
  constructor(status: number) {
    super(`fnn http status ${status}`);
    this.status = status;
  }
}

/** The body is not JSON, or not a JSON-RPC response for our request. */
export class FnnBadBodyError extends FnnError {
  override name = 'FnnBadBodyError';
}

/** No answer within `timeout_ms`. */
export class FnnTimeoutError extends FnnError {
  override name = 'FnnTimeoutError';
  readonly timeout_ms: number;
  constructor(method: string, timeout_ms: number) {
    super(`fnn ${method} timed out after ${timeout_ms} ms`);
    this.timeout_ms = timeout_ms;
  }
}

/** The request never produced an HTTP answer (connection refused, DNS, reset). */
export class FnnNetworkError extends FnnError {
  override name = 'FnnNetworkError';
}

/** A valid JSON answer whose shape does not match the method's response. */
export class FnnShapeError extends FnnError {
  override name = 'FnnShapeError';
}

/** An invoice repeats an attribute we read (the node uses the first, a naive reader the last): never trust it. */
export class FnnDuplicateAttrError extends FnnShapeError {
  override name = 'FnnDuplicateAttrError';
}

/** A number outside what we can carry: above 2^53 or negative. Never rounded silently. */
export class FnnRangeError extends FnnError {
  override name = 'FnnRangeError';
}

// Shapes that identify a node, a payment or an account. Masking too much costs a word of diagnosis, a leak costs more.
const NODE_IDENTIFIERS: [RegExp, (m: string) => string][] = [
  [/\/(?:ip4|ip6|dns4|dns6|dns|tcp|p2p)\/\S*/gi, () => '<masked>'], // multiaddress, up to the next space
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b(?::\d{1,5})?/g, () => '<masked>'], // IPv4, with its port
  // IPv6: with `::` or five groups and more (a time like 10:42:00 stays)
  [/\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}/gi, (m) => (m.includes('::') || m.split(':').length > 4 ? '<masked>' : m)],
  [/(?:Qm|12D3Koo)[1-9A-HJ-NP-Za-km-z]{44,}/g, () => '<masked>'], // base58 peer id (it may hold no digit)
  // a run of 16+ letters and digits with both in it: 0x/0X hex of any case, bare hex, base58 ids, ckt1 addresses,
  // fibt invoices. Pure decimal numbers (amounts, timeouts) and words stay.
  [/(?<![a-z0-9])(?=[a-z]*\d)(?=\d*[a-z])[a-z0-9]{16,}(?![a-z0-9])/gi, () => '<masked>'],
];
const MAX_TEXT = 300;

/** A text as one log-safe line: identifiers replaced by `<masked>`, whitespace collapsed, at most MAX_TEXT characters. */
export function maskNodeText(s: string): string {
  for (const [re, f] of NODE_IDENTIFIERS) s = s.replace(re, f);
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}...` : s; // cut after masking: a cut never splits an identifier open
}

/**
 * An error as one log-safe line: class name, JSON-RPC code (node errors), and the text through `maskNodeText`.
 * For the node's text only; our own error messages are printed as they are.
 */
export function safeNodeText(e: unknown): string {
  if (!(e instanceof Error)) return 'error';
  const code = e instanceof FnnRpcError ? ` ${e.code}` : '';
  const own = e instanceof FnnRpcError ? `fnn rpc error ${e.code}: ` : '';
  const text = maskNodeText(e.message.startsWith(own) ? e.message.slice(own.length) : e.message);
  return `${e.name}${code}${text ? `: ${text}` : ''}`;
}
