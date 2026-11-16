// lib/image-compress.ts  (client-only)
// Phone cameras give multi-MB photos; the server accepts 5KB-500KB.
// Resize to <=640px and step JPEG quality down until it fits.
export async function compressSelfie(dataUrl: string, maxSide = 640): Promise<string> {
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("Bad image"));
    i.src = dataUrl;
  });

  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);

  let q = 0.8;
  let out = canvas.toDataURL("image/jpeg", q);
  while (out.length * 0.75 > 450 * 1024 && q > 0.4) {
    q -= 0.1;
    out = canvas.toDataURL("image/jpeg", q);
  }
  return out;
}