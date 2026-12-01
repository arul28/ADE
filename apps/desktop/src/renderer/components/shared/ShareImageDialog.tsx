import { Copy, DownloadSimple } from "@phosphor-icons/react";
import { Dialog } from "../ui/dialog";
import { showToast } from "../app/toast/toastStore";
import { isAdeAvailable } from "../../lib/adeAvailability";
import "../home/homeWidgets.css";

/**
 * Preview of a drawn share card (a PNG data URL) with Save as… and Copy
 * image. Save goes through the desktop's share bridge; without it (ADE Web)
 * only Copy is offered, through the browser clipboard. Nothing is uploaded.
 */
export function ShareImageDialog({
  url,
  alt,
  title,
  description,
  fileName,
  onClose,
}: {
  url: string;
  alt: string;
  title: string;
  description: string;
  fileName: string;
  onClose: () => void;
}) {
  const shareBridge = isAdeAvailable(window.ade?.home?.share) ? window.ade.home.share : undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? null : onClose())}
      title={title}
      description={description}
      width={720}
      footer={(
        <div className="ade-shipped-share-actions">
          <button
            type="button"
            className="kit-btn"
            disabled={!shareBridge}
            onClick={() => {
              void shareBridge?.saveImage({ pngDataUrl: url, fileName }).then((result) => {
                if (result.ok) showToast({ tone: "success", title: "Image saved", message: result.path, durationMs: 3000 });
                else if (!result.canceled) showToast({ tone: "error", title: "Couldn't save the image", message: result.error });
              });
            }}
          >
            <DownloadSimple size={13} aria-hidden /> Save as…
          </button>
          <button
            type="button"
            className="kit-btn kit-btn-primary"
            onClick={() => {
              const copy = shareBridge
                ? shareBridge.copyImage(url)
                : fetch(url).then((response) => response.blob()).then((blob) => navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])).then(() => ({ ok: true as const }));
              void copy.then((result) => {
                if (result.ok) showToast({ id: "share-image-copied", tone: "success", title: "Image copied", durationMs: 1800 });
                else showToast({ tone: "error", title: "Couldn't copy the image" });
              }).catch(() => showToast({ tone: "error", title: "Couldn't copy the image" }));
            }}
          >
            <Copy size={13} aria-hidden /> Copy image
          </button>
        </div>
      )}
    >
      <img className="ade-shipped-share-preview" src={url} alt={alt} />
    </Dialog>
  );
}
