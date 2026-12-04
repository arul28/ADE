import { webFrameMain, type WebContents } from "electron";
import { isNoMacViewUrl } from "../../../shared/cloudMac";

/**
 * NoMac's Mac viewer page is another site's: the renderer that frames it sees
 * a loaded page, not whether the Mac's picture is up. This puts a small
 * reporter in that page, which posts `CloudMacViewReport`s to the window that
 * frames it. It changes nothing in the page, and keeps one key from it: Escape
 * gives the Mac back to the agent, as on every other screen.
 *
 * The page draws into one canvas and says everything else ("Reconnecting…")
 * in its status line, which is gone while the picture is up. Frames a second
 * on the canvas decide when the two disagree, so a line NoMac adds later does
 * not read as a lost picture.
 */
const REPORTER = `(() => {
  if (window.__daexMacView) return;
  window.__daexMacView = true;
  const tell = (report) => window.parent.postMessage({ daexMacView: report }, "*");
  let last = "";
  const read = () => {
    const canvas = document.querySelector("canvas");
    const line = document.querySelector('[role="status"]')?.textContent ?? "";
    const controlTaken = /took control/i.test(line);
    const live = Boolean(canvas) && (!line || /watching now/i.test(line) || Number(canvas.dataset.fps) > 0);
    const next = live + "|" + controlTaken;
    if (next === last) return;
    last = next;
    tell({ kind: "state", live, controlTaken });
  };
  new MutationObserver(read).observe(document.body, { childList: true, subtree: true, characterData: true, attributeFilter: ["data-fps"] });
  read();
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    tell({ kind: "escape" });
  }, true);
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.data?.daexMacView !== "snapshot") return;
    const canvas = document.querySelector("canvas");
    if (!canvas?.width) return;
    const copy = document.createElement("canvas");
    copy.width = Math.min(960, canvas.width);
    copy.height = Math.round(copy.width * canvas.height / canvas.width);
    copy.getContext("2d").drawImage(canvas, 0, 0, copy.width, copy.height);
    tell({ kind: "snapshot", dataUrl: copy.toDataURL("image/jpeg", 0.6), width: copy.width, height: copy.height });
  });
})()`;

const ENTER_PICTURE_IN_PICTURE = `(async () => {
  const canvas = document.querySelector("canvas");
  if (!canvas || !document.pictureInPictureEnabled) return false;
  const video = document.createElement("video");
  const capture = canvas.captureStream();
  video.muted = true;
  video.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;";
  video.srcObject = capture;
  document.body.appendChild(video);
  const end = () => {
    capture.getTracks().forEach((track) => track.stop());
    video.remove();
    window.parent.postMessage({ daexMacView: { kind: "pip", on: false } }, "*");
  };
  try {
    // A still desktop draws nothing new: this paint is the window's first frame.
    const playing = video.play();
    canvas.getContext("2d").drawImage(canvas, 0, 0);
    await playing;
    await video.requestPictureInPicture();
  } catch {
    end();
    return false;
  }
  video.addEventListener("leavepictureinpicture", end, { once: true });
  return true;
})()`;

const LEAVE_PICTURE_IN_PICTURE = `document.pictureInPictureElement
  ? document.exitPictureInPicture().then(() => true, () => false)
  : true`;

export function reportCloudMacViewPages(contents: WebContents): void {
  contents.on("did-frame-finish-load", (_event, isMainFrame, processId, routingId) => {
    if (isMainFrame) return;
    const frame = webFrameMain.fromId(processId, routingId);
    if (frame && isNoMacViewUrl(frame.url)) void frame.executeJavaScript(REPORTER).catch(() => undefined);
  });
}

/** Opens or closes the picture-in-picture window of the view page `url` that `contents` frames. */
export async function setCloudMacViewPictureInPicture(contents: WebContents, url: unknown, on: boolean): Promise<boolean> {
  if (!isNoMacViewUrl(url)) return false;
  const path = new URL(url as string).pathname;
  // Newest last: while one page replaces another, both are framed. Either may hold the window to close.
  const frames = contents.mainFrame.framesInSubtree
    .filter((candidate) => isNoMacViewUrl(candidate.url) && new URL(candidate.url).pathname === path);
  // The press happened in DAEX's own page, so the framed one is told it counts as a gesture.
  const answers = await Promise.all((on ? frames.slice(-1) : frames).map((frame) =>
    frame.executeJavaScript(on ? ENTER_PICTURE_IN_PICTURE : LEAVE_PICTURE_IN_PICTURE, true).then(Boolean, () => false)));
  return answers.length > 0 && answers.every(Boolean);
}
