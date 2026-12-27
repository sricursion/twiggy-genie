/** A refusal the caller can act on: what went wrong and what to do next. */
export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly next: string,
    readonly details: Record<string, unknown> = {},
    readonly status = 409,
  ) {
    super(message);
    this.name = 'ToolError';
  }
  toJSON() {
    return { code: this.code, message: this.message, next: this.next, ...this.details };
  }
}
