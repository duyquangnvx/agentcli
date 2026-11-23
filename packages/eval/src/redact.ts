const REDACTED = "[redacted]";
const ANTHROPIC_SECRET = /sk-ant-[A-Za-z0-9_-]*/g;

export const redact = (text: string, token: string): string =>
  text.replaceAll(token, REDACTED).replace(ANTHROPIC_SECRET, REDACTED);
