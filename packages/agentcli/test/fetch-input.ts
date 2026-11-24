/** The URL a fetch call was given, whichever form it took. */
export const urlOf = (input: string | URL | Request): string => {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
};

/** The form fields of a fetch call's body, sent as a string or as URLSearchParams. */
export const formOf = (body: RequestInit["body"]): URLSearchParams => {
  if (body instanceof URLSearchParams || typeof body === "string") return new URLSearchParams(body);
  return new URLSearchParams();
};
