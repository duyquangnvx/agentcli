const take = (value: string): string => value;
export const run = (text: string): string => take(JSON.parse(text));
