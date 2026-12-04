export class LlmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmError';
  }
}

/** Every provider in the chain failed (or none was usable). `attempts` never contains prompt content. */
export class LlmUnavailableError extends LlmError {
  constructor(
    message: string,
    readonly attempts: { provider: string; error: string; ms: number }[],
  ) {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}

/** A stream failed after text was already sent to the caller: no fallback is possible (it would duplicate text). */
export class LlmStreamBrokenError extends LlmError {
  constructor(
    message: string,
    readonly provider: string,
  ) {
    super(message);
    this.name = 'LlmStreamBrokenError';
  }
}

/** The caller went away (client disconnected / run cancelled). */
export class LlmAbortedError extends LlmError {
  constructor() {
    super('aborted');
    this.name = 'LlmAbortedError';
  }
}
