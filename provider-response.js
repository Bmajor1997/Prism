export async function boundedJSON(response) {
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw Error("Response limit");
    chunks.push(chunk);
  }
  // Identifiers can exceed the safe integer range. Those stay exact as text.
  return JSON.parse(
    Buffer.concat(chunks).toString("utf8"),
    (key, value, context) =>
      typeof value === "number" &&
      Number.isInteger(value) &&
      !Number.isSafeInteger(value) &&
      /^-?\d+$/.test(context?.source ?? "")
        ? context.source
        : value,
  );
}
