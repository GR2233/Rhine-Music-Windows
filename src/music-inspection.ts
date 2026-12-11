import * as THREE from "three";
import type { MusicAlbum } from "./music-types";
import { MUSIC_MODEL } from "./music-model";

/** 把秒数写成 3:49 / 1:02:03。 */
function clock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

function catalog(album: MusicAlbum): string {
  let hash = 0;
  for (const char of album.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `R-${String(hash % 100000).padStart(5, "0")}`;
}

/**
 * 抽出的卡盒背面：曲目单、版本信息和一张空白借阅卡。
 *
 * 只在选中专辑上存在，一张 1024 画布随选曲重画，不占用书架资源。
 */
export class InspectionBackCover {
  readonly mesh: THREE.Mesh;
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.canvas.height = 1024;
    this.context = this.canvas.getContext("2d")!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    // 背面朝后，采样时再镜像一次，翻过来文字才是正的。
    this.texture.wrapS = THREE.RepeatWrapping;
    this.texture.repeat.x = -1;
    this.texture.offset.x = 1;
    const geometry = new THREE.PlaneGeometry(2.98, 2.98);
    this.mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      map: this.texture,
      side: THREE.DoubleSide,
      toneMapped: false,
    }));
    // 背面朝后；负 X 缩放把贴图再镜像一次，转 180° 后文字才是正的。
    this.mesh.rotation.y = Math.PI;
    this.mesh.scale.x = -1;
    this.mesh.position.set(0, MUSIC_MODEL.center.y, -MUSIC_MODEL.depth / 2 - 0.003);
    this.mesh.userData.inspectionBack = true;
    this.mesh.visible = false;
  }

  update(album: MusicAlbum | undefined): void {
    this.mesh.visible = Boolean(album);
    if (!album) return;
    const context = this.context;
    const width = this.canvas.width;
    const height = this.canvas.height;
    context.fillStyle = "#d8cbb4";
    context.fillRect(0, 0, width, height);
    // 极轻的纸纹，避免大面积纯色。
    let seed = 17;
    for (let index = 0; index < 220; index += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const x = (seed / 4294967296) * width;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const y = (seed / 4294967296) * height;
      context.fillStyle = `rgba(80,60,40,${0.015 + (index % 4) * 0.006})`;
      context.fillRect(x, y, 1.4, 1.4);
    }
    const margin = 72;
    const ink = "#1e1913";
    const muted = "rgba(30,25,19,.7)";
    const accent = "#8a5a36";
    context.textBaseline = "alphabetic";
    context.fillStyle = muted;
    context.font = '500 22px "Microsoft YaHei", "Segoe UI", sans-serif';
    context.fillText("RHINE ARCHIVE / 借阅台", margin, 84);
    context.textAlign = "right";
    context.fillText(catalog(album), width - margin, 84);
    context.textAlign = "left";

    context.fillStyle = ink;
    context.font = '700 62px "Microsoft YaHei", "Segoe UI", sans-serif';
    context.fillText(this.clip(context, album.title || "未命名专辑", width - margin * 2, 62), margin, 164);
    context.fillStyle = muted;
    context.font = '400 34px "Microsoft YaHei", "Segoe UI", sans-serif';
    context.fillText(this.clip(context, album.artist || "", width - margin * 2, 34), margin, 218);

    context.strokeStyle = "rgba(43,38,32,.34)";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(margin, 256);
    context.lineTo(width - margin, 256);
    context.stroke();

    const tracks = album.tracks ?? [];
    const shown = tracks.slice(0, 11);
    let y = 312;
    context.font = '400 25px "Microsoft YaHei", "Segoe UI", sans-serif';
    for (let index = 0; index < shown.length; index += 1) {
      const track = shown[index];
      context.fillStyle = muted;
      context.font = '500 20px "Segoe UI", sans-serif';
      context.fillText(String(index + 1).padStart(2, "0"), margin, y);
      context.fillStyle = ink;
      context.font = '400 25px "Microsoft YaHei", "Segoe UI", sans-serif';
      context.fillText(this.clip(context, track.title || "", 560, 25), margin + 46, y);
      context.fillStyle = muted;
      context.font = '400 20px "Segoe UI", sans-serif';
      context.textAlign = "right";
      context.fillText(clock(track.duration), 735, y);
      context.textAlign = "left";
      y += 40;
    }
    if (tracks.length > shown.length) {
      context.fillStyle = muted;
      context.font = '400 20px "Microsoft YaHei", sans-serif';
      context.fillText(`+ ${tracks.length - shown.length} 首未列出`, margin + 46, y + 2);
    }

    // 右下借阅卡：留白给手写，不伪造播放历史。
    const cardX = 762;
    const cardY = 646;
    const cardW = 190;
    const cardH = 288;
    context.fillStyle = "#e6dac4";
    context.fillRect(cardX, cardY, cardW, cardH);
    context.strokeStyle = "rgba(43,38,32,.38)";
    context.lineWidth = 1.5;
    context.strokeRect(cardX, cardY, cardW, cardH);
    context.fillStyle = accent;
    context.font = '600 24px "Microsoft YaHei", sans-serif';
    context.fillText("借阅卡", cardX + 16, cardY + 38);
    context.strokeStyle = "rgba(43,38,32,.25)";
    context.beginPath();
    for (let row = 0; row < 5; row += 1) {
      const lineY = cardY + 82 + row * 38;
      context.moveTo(cardX + 16, lineY);
      context.lineTo(cardX + cardW - 16, lineY);
    }
    context.stroke();
    context.fillStyle = muted;
    context.font = '400 16px "Microsoft YaHei", sans-serif';
    context.fillText("编号", cardX + 16, cardY + 76);
    context.fillText("日期", cardX + 16, cardY + 114);

    const total = tracks.reduce((sum, track) => sum + (track.duration || 0), 0);
    const first = tracks[0];
    const resolution = first?.bitsPerSample && first?.sampleRate
      ? `${first.bitsPerSample} bit / ${(first.sampleRate / 1000).toFixed(1)} kHz` : "";
    const facts = [
      ["年份", album.year ? String(album.year) : "未标注"],
      ["曲目", `${album.trackCount ?? tracks.length} 首 · ${clock(total)}`],
      ["格式", [first?.format, resolution].filter(Boolean).join(" · ") || "未知"],
      ["档案", catalog(album)],
    ];
    context.font = '400 20px "Microsoft YaHei", "Segoe UI", sans-serif';
    facts.forEach(([label, value], index) => {
      const lineY = 764 + index * 42;
      context.fillStyle = muted;
      context.fillText(label, margin, lineY);
      context.fillStyle = ink;
      context.fillText(this.clip(context, value, 430, 20), margin + 92, lineY);
    });

    // 底部条码，用专辑 ID 生成，纯装饰。
    context.fillStyle = "rgba(43,38,32,.8)";
    let barX = width - margin - 300;
    let barSeed = 7;
    for (let index = 0; index < 52; index += 1) {
      barSeed = (barSeed * 1103515245 + 12345) >>> 0;
      const bar = 1 + (barSeed % 3);
      context.fillRect(barX, 906, bar, 46);
      barX += bar + 2;
    }

    this.texture.needsUpdate = true;
  }

  private clip(context: CanvasRenderingContext2D, value: string, max: number, size: number): string {
    if (!value) return "";
    if (context.measureText(value).width <= max) return value;
    let text = value;
    while (text.length > 1 && context.measureText(`${text}…`).width > max) text = text.slice(0, -1);
    return `${text}…`;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.texture.dispose();
  }
}

/** 详情检视时落在卡盒背后的柔光，给深色空间一个“展台”的焦点。 */
export class InspectionHalo {
  readonly sprite: THREE.Sprite;

  constructor() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d")!;
    const gradient = context.createRadialGradient(128, 128, 8, 128, 128, 128);
    gradient.addColorStop(0, "rgba(255,242,220,.92)");
    gradient.addColorStop(0.42, "rgba(255,232,198,.34)");
    gradient.addColorStop(1, "rgba(255,225,185,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 256, 256);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    }));
    this.sprite.scale.set(7.5, 7.5, 1);
    this.sprite.visible = false;
    this.sprite.renderOrder = 1;
  }

  update(opacity: number, color: string): void {
    const material = this.sprite.material as THREE.SpriteMaterial;
    material.opacity = opacity;
    material.color.set(color);
    this.sprite.visible = opacity > 0.005;
  }

  dispose(): void {
    this.sprite.material.map?.dispose();
    this.sprite.material.dispose();
  }
}
