// Builds a tracked address. The server saves exactly what the form previews.
export const slug = (v) =>
  String(v ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
export function trackedLink(
  { destination, source, medium, content },
  campaign,
) {
  let url;
  try {
    url = new URL(destination);
  } catch {
    throw Error("Enter a full https:// landing page address");
  }
  if (url.protocol !== "https:" || url.username || url.password)
    throw Error("Enter a full https:// landing page address");
  const tags = {
    source: slug(source),
    medium: slug(medium),
    content: slug(content),
  };
  if (!tags.source || !tags.medium) throw Error("Enter a source and medium");
  // Other parameters keep their exact text. Some sites sign them. Tracking
  // copied from another campaign is dropped.
  const query = url.search
    .slice(1)
    .split("&")
    .filter((p) => p && !/^utm_/i.test(p));
  query.push(
    "utm_source=" + tags.source,
    "utm_medium=" + tags.medium,
    "utm_campaign=" + campaign,
  );
  if (tags.content) query.push("utm_content=" + tags.content);
  const address = url.href.split(/[?#]/)[0] + "?" + query.join("&") + url.hash;
  if (address.length > 2000) throw Error("The address is too long");
  return { address, tags };
}
