// A tiny validator for the JSON Schema subset the demo tools use: type, required, enum, minimum, maximum, items.
// Returns an error message naming the field, or null when the value is acceptable.

type S = Record<string, unknown>;

export function validate(schema: S, value: unknown, path = "input"): string | null {
  const type = schema.type as string | undefined;
  if (type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return path + " must be an object";
    const obj = value as Record<string, unknown>;
    for (const key of (schema.required as string[] | undefined) ?? []) {
      if (obj[key] === undefined) return key + " is required";
    }
    const props = (schema.properties ?? {}) as Record<string, S>;
    for (const [key, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      if (!(key in props)) return "unknown field " + key;
      const err = validate(props[key], v, key);
      if (err) return err;
    }
    return null;
  }
  if (type === "string") {
    if (typeof value !== "string") return path + " must be a string";
  } else if (type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) return path + " must be an integer";
  } else if (type === "boolean") {
    if (typeof value !== "boolean") return path + " must be true or false";
  } else if (type === "array") {
    if (!Array.isArray(value)) return path + " must be an array";
    for (const item of value) {
      const err = validate((schema.items ?? {}) as S, item, path + " item");
      if (err) return err;
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return path + " must be one of " + schema.enum.join(", ");
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return path + " must be at least " + schema.minimum;
    if (typeof schema.maximum === "number" && value > schema.maximum) return path + " must be at most " + schema.maximum;
  }
  return null;
}
