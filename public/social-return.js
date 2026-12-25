const params = new URLSearchParams(location.search);
history.replaceState(null, "", "/social/return");
const message = document.querySelector("[role=status]");
try {
  if (!params.get("code") || !params.get("state"))
    throw Error("The platform did not grant access");
  const response = await fetch("/api/action/social-finish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: params.get("code"),
      state: params.get("state"),
    }),
    redirect: "error",
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Access could not be saved");
  message.textContent = result.message;
} catch (e) {
  message.textContent =
    e.message + ". Return to Social media and start again while signed in.";
}
