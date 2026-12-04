type ResumePayload = {
  base64: string;
  contentType: string;
  filename: string;
};

/** Save server-delivered private CV bytes without navigating to the vault host. */
export function downloadResume(payload: ResumePayload) {
  const bytes = Uint8Array.from(window.atob(payload.base64), (ch) => ch.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: payload.contentType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = payload.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Fetch a CV through the server fn and save it; every failure becomes a message, never silence. */
export async function fetchAndDownloadResume(
  fetchResume: () => Promise<
    | { ok: true; base64: string; contentType: string; filename: string }
    | { ok: false; error: string }
  >,
  onError: (message: string) => void,
) {
  try {
    const out = await fetchResume();
    if (out.ok) downloadResume(out);
    else onError(out.error);
  } catch {
    onError("The CV could not be downloaded right now. Please try again.");
  }
}
