/** Starts D1 the way Workers run it and creates the given tables. Give the binding to `createD1Client`, and call `stop` when the tests are done. */
export function startD1(statements?: readonly string[]): Promise<{ binding: unknown; stop(): Promise<void> }>
