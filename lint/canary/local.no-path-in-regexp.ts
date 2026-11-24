export const matches = (dir: string, text: string): boolean => new RegExp(`^${dir}$`).test(text);
