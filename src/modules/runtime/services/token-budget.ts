/**
 * Token budget shared down a run tree: a sub-run's tokens count against its own limit AND every
 * ancestor's (limits.maxTotalTokens), so one request can't spend more than its top-level agent allows.
 */
export class TokenBudget {
  private used = 0;

  constructor(
    private readonly max: number | null,
    private readonly parent?: TokenBudget,
  ) {}

  add(tokens: number): void {
    this.used += tokens;
    this.parent?.add(tokens);
  }

  exceeded(): boolean {
    return (this.max !== null && this.used > this.max) || (this.parent?.exceeded() ?? false);
  }
}
