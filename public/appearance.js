// Apply the last saved palette before the first content is painted.
// Never cache account details, product state or credentials here.
try {
  const saved = localStorage.getItem("prism-theme");
  if (
    saved === "light" ||
    (saved === "system" && matchMedia("(prefers-color-scheme: light)").matches)
  )
    document.body.classList.remove("dark");
  document.body.classList.toggle(
    "rail",
    localStorage.getItem("prism-rail") === "true",
  );
} catch {
  /* Restricted storage uses the default appearance. */
}
