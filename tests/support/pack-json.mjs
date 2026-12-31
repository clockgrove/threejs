// Reference pack resources are compact. The manifest uses two-space indentation and a final newline.
function sorted(_key, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]),
  );
}

export const canonicalJson = (value) => JSON.stringify(value, sorted);
export const manifestJson = (value) => `${JSON.stringify(value, sorted, 2)}\n`;
