export async function firebaseProject(project, token, request = fetch) {
  if (
    typeof project !== "string" ||
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)
  )
    throw Error("Invalid project");
  const response = await request(
    "https://firebase.googleapis.com/v1beta1/projects/" + project,
    {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!response.ok)
    throw Error("Firebase authorization or availability failure");
  const value = await response.json();
  if (value.projectId !== project || typeof value.state !== "string")
    throw Error("Invalid Firebase response");
  return {
    projectId: project,
    displayName: String(value.displayName || project),
    state: value.state,
  };
}
