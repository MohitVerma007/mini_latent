export abstract class HttpError extends Error {
  abstract readonly statusCode: number;
  readonly code: string;

  protected constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

export class ValidationError extends HttpError {
  readonly statusCode = 400;
  constructor(message = 'bad_request') {
    super('bad_request', message);
  }
}

export class ConflictError extends HttpError {
  readonly statusCode = 409;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(code = 'conflict', details?: Readonly<Record<string, unknown>>) {
    super(code, code);
    this.details = details;
  }
}

export class PayloadTooLargeError extends HttpError {
  readonly statusCode = 413;
  constructor() {
    super('payload_too_large', 'payload_too_large');
  }
}

export class OverloadError extends HttpError {
  readonly statusCode = 429;
  constructor(message = 'overloaded') {
    super('overloaded', message);
  }
}

export class NotFoundError extends HttpError {
  readonly statusCode = 404;
  constructor(message = 'not_found') {
    super('not_found', message);
  }
}

export class MalformedPayloadError extends HttpError {
  readonly statusCode = 422;
  constructor(message = 'malformed_payload') {
    super('malformed_payload', message);
  }
}

export class NonMonotonicError extends HttpError {
  readonly statusCode = 422;
  constructor() {
    super('non_monotonic', 'non_monotonic');
  }
}
