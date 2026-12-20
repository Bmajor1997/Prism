const params = new URLSearchParams(location.search);
history.replaceState(null, "", "/google/return");
const message = document.querySelector("[role=status]");
try {
  if (
    params.has("error") ||
    params.getAll("code").length !== 1 ||
    params.getAll("state").length !== 1
  )
    throw Error();
  const response = await fetch("/api/google/finish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: params.get("code"),
      state: params.get("state"),
    }),
    redirect: "error",
  });
  if (!response.ok) throw Error();
  message.textContent = "Authorization saved. Discovery is queued.";
  location.replace("/#page=Integrations&section=Accounts");
} catch {
  message.textContent =
    "Access could not be saved. Return to Accounts, check the client configuration and start again in the same signed-in session.";
}
