export const browseIdentity = (...parts: (string | boolean)[]) => JSON.stringify(parts);

export function frameFailed(failure: { uri: string; headers: object } | null, uri: string, headers: object) {
  return failure?.uri === uri && failure.headers === headers;
}
