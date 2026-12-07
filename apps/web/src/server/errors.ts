export class HttpError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  headers: Record<string, string>;

  constructor(
    status: number,
    code: string,
    message: string,
    extra: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
    this.headers = headers;
  }
}

export const badRequest = (message: string, extra?: Record<string, unknown>) =>
  new HttpError(400, 'bad_request', message, extra);
export const unauthorized = (message = 'Authentication required') =>
  new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Forbidden') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const conflict = (message: string, extra?: Record<string, unknown>) =>
  new HttpError(409, 'conflict', message, extra);
export const organizationRequired = () =>
  new HttpError(409, 'organization_required', 'Select or create an organisation workspace first');
export const quotaExceeded = (message: string, extra?: Record<string, unknown>) =>
  new HttpError(402, 'quota_exceeded', message, extra);
export const tooLarge = (message = 'Request body too large') =>
  new HttpError(413, 'payload_too_large', message);
export const rateLimited = (retryAfterSeconds = 60, message = `Too many requests; retry after ${retryAfterSeconds} s.`) =>
  new HttpError(
    429,
    'rate_limited',
    message,
    { retryAfterSeconds },
    { 'Retry-After': String(retryAfterSeconds) },
  );
export const serviceUnavailable = (code = 'unavailable', message = 'Service unavailable') =>
  new HttpError(503, code, message);
