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
  constructor(message = 'bad_request') { super('bad_request', message); }
}

export class ConflictError extends HttpError {
  readonly statusCode = 409;
  constructor(message = 'conflict') { super('conflict', message); }
}

export class OverloadError extends HttpError {
  readonly statusCode = 429;
  constructor(message = 'overloaded') { super('overloaded', message); }
}

export class NotFoundError extends HttpError {
  readonly statusCode = 404;
  constructor(message = 'not_found') { super('not_found', message); }
}

export class MalformedPayloadError extends HttpError {
  readonly statusCode = 422;
  constructor(message = 'malformed_payload') { super('malformed_payload', message); }
}
