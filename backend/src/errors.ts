export type ErrorCode =
  | 'INVALID_URL'
  | 'UNSUPPORTED_URL'
  | 'UNSUPPORTED_CONTENT'
  | 'UNAUTHORIZED'
  | 'ACCOUNT_DISABLED'
  | 'FORBIDDEN'
  | 'INVALID_INPUT'
  | 'CONFLICT'
  | 'LIMIT_REACHED'
  | 'RATE_LIMITED'
  | 'BUSY'
  | 'NOT_FOUND'
  | 'EXPIRED'
  | 'PRIVATE_OR_LOGIN_REQUIRED'
  | 'AGE_RESTRICTED'
  | 'VIDEO_TOO_LONG'
  | 'DURATION_UNKNOWN'
  | 'LIVE_UNSUPPORTED'
  | 'UNAVAILABLE'
  | 'PLATFORM_BLOCKED'
  | 'NO_VIDEO'
  | 'TOO_LARGE'
  | 'TIMEOUT'
  | 'REDIRECT_REJECTED'
  | 'RESOLVE_FAILED'
  | 'EXTRACTION_FAILED'
  | 'PROCESSING_FAILED'
  | 'INTERNAL';

const STATUS: Record<ErrorCode, number> = {
  INVALID_URL: 400,
  UNSUPPORTED_URL: 400,
  UNSUPPORTED_CONTENT: 422,
  UNAUTHORIZED: 401,
  ACCOUNT_DISABLED: 403,
  FORBIDDEN: 403,
  INVALID_INPUT: 400,
  CONFLICT: 409,
  LIMIT_REACHED: 429,
  RATE_LIMITED: 429,
  BUSY: 503,
  NOT_FOUND: 404,
  EXPIRED: 410,
  PRIVATE_OR_LOGIN_REQUIRED: 422,
  AGE_RESTRICTED: 422,
  VIDEO_TOO_LONG: 422,
  DURATION_UNKNOWN: 422,
  LIVE_UNSUPPORTED: 422,
  UNAVAILABLE: 422,
  PLATFORM_BLOCKED: 502,
  NO_VIDEO: 422,
  TOO_LARGE: 413,
  TIMEOUT: 504,
  REDIRECT_REJECTED: 400,
  RESOLVE_FAILED: 422,
  EXTRACTION_FAILED: 502,
  PROCESSING_FAILED: 500,
  INTERNAL: 500,
};

/** An error whose message is safe to show to the (authenticated) user. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  /** Internal diagnostic detail (sanitised extractor output). Logged on the server, never sent to clients. */
  readonly detail?: string;
  constructor(code: ErrorCode, message: string, options?: { cause?: unknown; detail?: string }) {
    super(message, options);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code];
    if (options?.detail) this.detail = options.detail;
  }
}

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  return new AppError('INTERNAL', 'Something went wrong while processing the video.', { cause: err });
}
