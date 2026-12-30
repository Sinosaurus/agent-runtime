export type ServiceClientFailure =
  | 'timeout'
  | 'network'
  | 'http'
  | 'invalid-response'
  | 'invalid-request';

export interface ServiceClientErrorOptions extends ErrorOptions {
  reason?: ServiceClientFailure;
}

export class ServiceClientError extends Error {
  readonly reason: ServiceClientFailure;

  constructor(
    readonly service: string,
    message: string,
    readonly status?: number,
    readonly retryable = false,
    options?: ServiceClientErrorOptions,
  ) {
    super(message, options);
    this.name = ServiceClientError.name;
    this.reason = options?.reason ?? (status === undefined ? 'network' : 'http');
  }
}
