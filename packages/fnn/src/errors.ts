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
