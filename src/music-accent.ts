/**
 * 从封面取一个适合做边缘光的颜色。
 *
 * 只在详情/正在播放的专辑上调用；按 URL 缓存，滚动货架不会触发取色。
 * 图片缩到 24×24 再统计，避免大图解码和逐像素开销。
 */

const cache = new Map<string, string>();

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0")).join("")}`;
}

function extract(image: HTMLImageElement): string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 24;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return "";
  context.drawImage(image, 0, 0, 24, 24);
  const data = context.getImageData(0, 0, 24, 24).data;
  let r = 0, g = 0, b = 0, weight = 0;
  let fallbackR = 0, fallbackG = 0, fallbackB = 0, fallback = 0;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3] / 255;
    if (alpha < 0.5) continue;
    const red = data[index], green = data[index + 1], blue = data[index + 2];
    const max = Math.max(red, green, blue), min = Math.min(red, green, blue);
    const saturation = max === 0 ? 0 : (max - min) / max;
    fallbackR += red * alpha; fallbackG += green * alpha; fallbackB += blue * alpha; fallback += alpha;
    // 偏向有颜色、不过暗的像素，避免封面大面积黑底把颜色拉没。
    if (saturation > 0.18 && max > 40) {
      const benefit = 0.35 + saturation * 2.2 + (max / 255) * 0.4;
      r += red * alpha * benefit; g += green * alpha * benefit; b += blue * alpha * benefit;
      weight += alpha * benefit;
    }
  }
  if (!weight && fallback) return toHex(fallbackR / fallback, fallbackG / fallback, fallbackB / fallback);
  if (!weight) return "";
  const color = { r: r / weight, g: g / weight, b: b / weight };
  // 转 HSL，把亮度抬到适合做光的范围，避免颜色太黑或太荧光。
  const max = Math.max(color.r, color.g, color.b) / 255;
  const min = Math.min(color.r, color.g, color.b) / 255;
  const lightness = (max + min) / 2;
  const target = Math.max(0.56, Math.min(0.74, lightness));
  const scale = target / Math.max(0.001, lightness);
  return toHex(color.r * scale, color.g * scale, color.b * scale);
}

/** 取封面主色；拿不到时回调空字符串，调用方保留默认暖光。 */
export function coverAccent(url: string | undefined, done: (color: string) => void): void {
  if (!url) { done(""); return; }
  const cached = cache.get(url);
  if (cached !== undefined) { done(cached); return; }
  const image = new Image();
  image.decoding = "async";
  image.onload = () => {
    let color = "";
    try { color = extract(image); } catch { /* 跨域或解码失败时保持默认色 */ }
    cache.set(url, color);
    done(color);
  };
  image.onerror = () => { cache.set(url, ""); done(""); };
  image.src = url;
}
