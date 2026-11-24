type Shape = { kind: "circle" } | { kind: "square" };
export function name(shape: Shape): string {
  switch (shape.kind) {
    case "circle":
      return "circle";
  }
  return "unknown";
}
