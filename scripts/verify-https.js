const origin = new URL(process.env.PRISM_VERIFY_ORIGIN || "");
if (origin.protocol !== "https:" || origin.username || origin.password)
  throw Error("A public HTTPS origin is required");
const response = await fetch(new URL("/api/config", origin), {
  redirect: "error",
  signal: AbortSignal.timeout(15000),
});
if (!response.ok || !(await response.json()).hosted)
  throw Error("Hosted config unavailable");
if (
  !response.headers
    .get("content-security-policy")
    ?.includes("frame-ancestors 'none'")
)
  throw Error("Missing CSP");
const state = await fetch(new URL("/api/state", origin), {
  redirect: "error",
  signal: AbortSignal.timeout(15000),
});
if (state.status !== 401) throw Error("Unauthenticated state must be rejected");
console.log(
  JSON.stringify({
    origin: origin.origin,
    tlsVerified: true,
    unauthenticatedAccessDenied: true,
  }),
);
