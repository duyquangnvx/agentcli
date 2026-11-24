export function run(): void {
  try {
    run();
  } catch (error) {
    throw new Error(`failed: ${String(error)}`);
  }
}
