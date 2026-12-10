import { count, statsAllowed, setStatsAllowed, onStatsChange } from "./count.js";
import {
  parseWebp,
  pngWithGrab,
  zipStored,
  safeName,
  GrabError,
  MAX_BYTES,
  MAX_FILES,
  MAX_TOTAL,
  MAX_PIXELS,
  MAX_OUT_TOTAL,
} from "./core.js";
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
let req = 0,
  url = null;
async function toPng(bytes, w) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: "image/webp" }), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  if (bmp.width !== w.width || bmp.height !== w.height || bmp.width * bmp.height > MAX_PIXELS) {
    bmp.close?.();
    throw new GrabError("The decoded image size does not match the file header.");
  }
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext("2d", { colorSpace: "srgb" }).drawImage(bmp, 0, 0);
  bmp.close?.();
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  if (!blob) throw new GrabError("The browser could not encode the PNG.");
  return new Uint8Array(await blob.arrayBuffer());
}
$("files").addEventListener("change", async () => {
  const files = [...$("files").files];
  const my = ++req;
  $("out").hidden = true;
  $("status").innerHTML = "";
  if (url) {
    URL.revokeObjectURL(url);
    url = null;
  }
  if (!files.length) return;
  const total = files.reduce((s, f) => s + f.size, 0);
  if (files.length > MAX_FILES || total > MAX_TOTAL) {
    $("status").innerHTML =
      `<div class="error" role="alert">Please choose at most ${MAX_FILES} files and ${MAX_TOTAL / 1048576} MB at a time.</div>`;
    return;
  }
  const rows = [],
    outs = [],
    used = new Set();
  let outTotal = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    $("status").innerHTML = `<div class="empty" role="status">Converting ${i + 1} of ${files.length}…</div>`;
    try {
      if (f.size > MAX_BYTES) throw new GrabError(`Larger than ${MAX_BYTES / 1048576} MB.`);
      let bytes;
      try {
        bytes = new Uint8Array(await f.arrayBuffer());
      } catch {
        throw new GrabError("The file could not be read.");
      }
      if (my !== req) return;
      const w = parseWebp(bytes);
      if (w.width * w.height > MAX_PIXELS) throw new GrabError("The image is too large.");
      let png;
      try {
        png = await toPng(bytes, w);
      } catch (e) {
        throw e instanceof GrabError ? e : new GrabError("The browser could not decode this WebP.");
      }
      if (my !== req) return;
      if (w.grab) png = pngWithGrab(png, w.grab.x, w.grab.y);
      if (outTotal + png.length > MAX_OUT_TOTAL)
        throw new GrabError(
          `The converted files would exceed ${MAX_OUT_TOTAL / 1048576} MB; convert fewer files at a time.`,
        );
      outTotal += png.length;
      const base = safeName(f.name).replace(/\.webp$/i, "");
      let name = base + ".png",
        k = 1;
      while (used.has(name.toLowerCase())) name = base + ` (${k++}).png`;
      used.add(name.toLowerCase());
      outs.push({ name, data: png });
      rows.push(
        `<tr><td>${esc(f.name)}</td><td>${w.width} × ${w.height}</td><td>${w.grab ? `${w.grab.x}, ${w.grab.y}` : "none"}</td><td>${esc(name)}</td></tr>`,
      );
    } catch (e) {
      if (my !== req) return;
      rows.push(
        `<tr><td>${esc(f.name)}</td><td colspan="3">Not converted: ${esc(e instanceof GrabError ? e.message : "unexpected error")}</td></tr>`,
      );
    }
  }
  if (my !== req) return;
  $("rows").innerHTML = rows.join("");
  $("dl").parentElement.hidden = !outs.length;
  if (outs.length) {
    let zip;
    try {
      zip = zipStored(outs);
    } catch (e) {
      $("status").innerHTML =
        `<div class="error" role="alert">The ZIP could not be created: ${esc(e.message || "unexpected error")}</div>`;
      $("rows").innerHTML = rows.join("");
      $("out").hidden = false;
      $("dl").parentElement.hidden = true;
      return;
    }
    url = URL.createObjectURL(new Blob([zip], { type: "application/zip" }));
    $("dl").href = url;
    $("dl").download = outs.length === 1 ? outs[0].name.replace(/\.png$/, "") + ".zip" : "webp-to-png.zip";
  }
  $("out").hidden = false;
  $("status").innerHTML =
    `<div class="empty" role="status">${outs.length} of ${files.length} file(s) converted.</div>`;
  count("webpgrab", outs.length ? "run-ok" : "run-rejected");
});
const statsBox = $("stats");
if (statsBox) {
  statsBox.checked = statsAllowed();
  onStatsChange((v) => {
    statsBox.checked = v;
  });
  statsBox.addEventListener("change", () => {
    setStatsAllowed(statsBox.checked);
    if (statsBox.checked) count("webpgrab", "view");
  });
}
count("webpgrab", "view");
