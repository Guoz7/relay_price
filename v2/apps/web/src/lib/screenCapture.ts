/**
 * Captures one crisp native-resolution frame from the user's real live browser tab,
 * native window, or tiled desktop via the standard Screen Capture API, then immediately
 * stops all media tracks so the browser sharing indicator disappears right away.
 */
export async function captureRealScreen(preferCurrentTab = true): Promise<string | null> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
    return null;
  }
  let stream: MediaStream | null = null;
  try {
    const opts: DisplayMediaStreamOptions & {
      preferCurrentTab?: boolean;
      selfBrowserSurface?: "include" | "exclude";
    } = {
      video: {
        width: { ideal: 2560 },
        height: { ideal: 1600 },
        frameRate: { ideal: 15, max: 30 },
      },
      audio: false,
      preferCurrentTab,
      selfBrowserSurface: "include",
    };
    stream = await navigator.mediaDevices.getDisplayMedia(opts);
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();
    // Wait two animation frames so Chromium renders a crisp non-black frame
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 120));

    const w = video.videoWidth || 1440;
    const h = video.videoHeight || 900;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  } finally {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
  }
}
