export async function withCleanup<T>(
  work: () => Promise<T>,
  cleanup: () => Promise<void>,
): Promise<T> {
  let value: T;
  try {
    value = await work();
  } catch (error) {
    throw await afterCleanup(error, cleanup);
  }
  await cleanup();
  return value;
}

async function afterCleanup(error: unknown, cleanup: () => Promise<void>): Promise<unknown> {
  try {
    await cleanup();
    return error;
  } catch (cleanupError) {
    const message = error instanceof Error ? error.message : "A non-Error value was thrown";
    return new AggregateError(
      [error, cleanupError],
      `${message}; cleaning up after it failed too.`,
    );
  }
}
