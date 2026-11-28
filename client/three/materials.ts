import * as THREE from 'three';
import { COLOR_GROUP_HEX, CURRENCY_SYMBOL } from '../../shared/constants';
import type { BoardTile } from '../../shared/types';

let cachedToonGradient: THREE.DataTexture | null = null;
const cachedDiceTextures = new Map<number, THREE.CanvasTexture>();

/**
 * Creates a 4-step cel-shading ramp texture with NearestFilter for crisp
 * Overcooked-inspired cartoon lighting bands.
 */
export function createToonGradientMap(): THREE.DataTexture {
  if (cachedToonGradient) {
    return cachedToonGradient;
  }

  // 4-step warm cartoon ramp: deep shadow -> mid shadow -> lit -> bright highlight
  const steps = [110, 168, 224, 255];
  const data = new Uint8Array(steps.length * 4);
  for (let i = 0; i < steps.length; i++) {
    const v = steps[i];
    data[i * 4 + 0] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }

  const texture = new THREE.DataTexture(data, steps.length, 1, THREE.RGBAFormat);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  cachedToonGradient = texture;
  return texture;
}

export interface ToonMaterialOptions {
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
  map?: THREE.Texture;
  transparent?: boolean;
  opacity?: number;
  side?: THREE.Side;
}

/**
 * Helper to create a warm cel-shaded MeshToonMaterial sharing the 4-step gradient ramp.
 */
export function createToonMaterial(
  color: THREE.ColorRepresentation,
  options: ToonMaterialOptions = {},
): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({
    color,
    gradientMap: createToonGradientMap(),
    emissive:
      options.emissive !== undefined
        ? new THREE.Color(options.emissive)
        : new THREE.Color(0x000000),
    emissiveIntensity: options.emissiveIntensity ?? 0,
    map: options.map ?? null,
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1,
    side: options.side ?? THREE.FrontSide,
  });
  return mat;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  startY: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 3,
): number {
  const words = text.toUpperCase().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);

  const clamped = lines.slice(0, maxLines);
  for (let i = 0; i < clamped.length; i++) {
    ctx.fillText(clamped[i], cx, startY + i * lineHeight, maxWidth);
  }
  return startY + clamped.length * lineHeight;
}

function drawPricePill(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  label: string,
  bgColor = '#3b1f12',
  textColor = '#fef3c7',
): void {
  ctx.save();
  ctx.font = '900 32px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
  const textWidth = ctx.measureText(label).width;
  const pw = Math.max(118, textWidth + 36);
  const ph = 46;
  roundRectPath(ctx, cx - pw / 2, cy - ph / 2, pw, ph, 22);
  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, cy + 2);
  ctx.restore();
}

function drawShawarmaSkewerIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  accent: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);

  // Soft badge circle
  ctx.beginPath();
  ctx.arc(0, 0, 44, 0, Math.PI * 2);
  ctx.fillStyle = '#fff3d6';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#3b1f12';
  ctx.stroke();

  // Skewer pole
  ctx.fillStyle = '#94a3b8';
  ctx.fillRect(-4, -36, 8, 66);

  // Roasted meat cone
  ctx.beginPath();
  ctx.moveTo(-22, -16);
  ctx.lineTo(22, -16);
  ctx.lineTo(14, 22);
  ctx.lineTo(-14, 22);
  ctx.closePath();
  ctx.fillStyle = '#b45309';
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = '#3b1f12';
  ctx.stroke();

  // Crispy sear stripes
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-14, -4);
  ctx.lineTo(14, -4);
  ctx.moveTo(-11, 8);
  ctx.lineTo(11, 8);
  ctx.stroke();

  // Tomato crown
  ctx.beginPath();
  ctx.arc(0, -22, 11, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#3b1f12';
  ctx.stroke();

  ctx.restore();
}

function drawHubIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, index: number): void {
  ctx.save();
  ctx.translate(cx, cy);

  ctx.beginPath();
  ctx.arc(0, 0, 50, 0, Math.PI * 2);
  ctx.fillStyle = '#e0f2fe';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  if (index === 35) {
    // Carmelit Underground (Haifa Subway)
    roundRectPath(ctx, -32, -16, 64, 34, 10);
    ctx.fillStyle = '#0284c7';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();

    ctx.fillStyle = '#fef08a';
    roundRectPath(ctx, -22, -8, 18, 12, 3);
    ctx.fill();
    roundRectPath(ctx, 4, -8, 18, 12, 3);
    ctx.fill();

    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-32, 8, 64, 5);
  } else if (index === 25) {
    // Wolt Scooter Squad
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(-20, 18, 10, 0, Math.PI * 2);
    ctx.arc(20, 18, 10, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 4;
    roundRectPath(ctx, -26, -4, 42, 18, 8);
    ctx.fillStyle = '#06b6d4';
    ctx.fill();
    ctx.stroke();

    roundRectPath(ctx, -28, -24, 22, 20, 4);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.stroke();
  } else if (index === 15) {
    // Egged Bus 480
    roundRectPath(ctx, -32, -14, 64, 30, 7);
    ctx.fillStyle = '#16a34a';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();

    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(-24, -8, 16, 10);
    ctx.fillRect(-2, -8, 16, 10);
    ctx.fillRect(18, -8, 10, 10);

    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(-18, 18, 8, 0, Math.PI * 2);
    ctx.arc(18, 18, 8, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Sherut Taxi #4 (Yellow Monit Sherut van)
    roundRectPath(ctx, -30, -14, 60, 30, 8);
    ctx.fillStyle = '#facc15';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();

    ctx.fillStyle = '#bae6fd';
    ctx.fillRect(-22, -8, 18, 10);
    ctx.fillRect(2, -8, 20, 10);

    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(-17, 18, 8, 0, Math.PI * 2);
    ctx.arc(17, 18, 8, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawUtilityIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  index: number,
): void {
  ctx.save();
  ctx.translate(cx, cy);

  ctx.beginPath();
  ctx.arc(0, 0, 50, 0, Math.PI * 2);
  ctx.fillStyle = '#fef9c3';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#3b1f12';
  ctx.stroke();

  if (index === 12) {
    // Osem Bamba Factory - Bright yellow-orange cartoon Bamba pouch
    roundRectPath(ctx, -22, -26, 44, 54, 8);
    ctx.fillStyle = '#fbbf24';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#3b1f12';
    ctx.stroke();

    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-20, -18, 40, 12);
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(-20, 12, 40, 8);

    ctx.beginPath();
    ctx.arc(0, 2, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#fef3c7';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.stroke();
  } else {
    // Amba & Tahini Refinery - Mango-gold Amba bottle
    roundRectPath(ctx, -18, -10, 36, 40, 12);
    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#3b1f12';
    ctx.stroke();

    ctx.fillStyle = '#22c55e';
    ctx.fillRect(-9, -28, 18, 18);
    ctx.strokeRect(-9, -28, 18, 18);

    ctx.beginPath();
    ctx.arc(0, 10, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#fef08a';
    ctx.fill();
  }

  ctx.restore();
}

function drawChanceArtwork(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#fbbf24');
  grad.addColorStop(0.5, '#f59e0b');
  grad.addColorStop(1, '#ea580c');
  ctx.fillStyle = grad;
  ctx.fillRect(10, 10, w - 20, h - 20);

  // Diagonal burst stripes
  ctx.save();
  ctx.globalAlpha = 0.2;
  ctx.fillStyle = '#fef9c3';
  for (let i = -h; i < w + h; i += 44) {
    ctx.beginPath();
    ctx.moveTo(i, 10);
    ctx.lineTo(i + 22, 10);
    ctx.lineTo(i - 80 + 22, h - 10);
    ctx.lineTo(i - 80, h - 10);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  ctx.fillStyle = '#fffbeb';
  ctx.strokeStyle = '#3b1f12';
  ctx.lineWidth = 8;
  ctx.font = '900 30px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.strokeText('AMBA RUSH', w / 2, 54);
  ctx.fillText('AMBA RUSH', w / 2, 54);

  // Giant cartoon ? emblem
  ctx.save();
  ctx.translate(w / 2, h / 2 + 6);
  ctx.beginPath();
  ctx.arc(0, 0, 68, 0, Math.PI * 2);
  ctx.fillStyle = '#fef3c7';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#3b1f12';
  ctx.stroke();

  ctx.font = '900 92px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
  ctx.fillStyle = '#d97706';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 7;
  ctx.strokeText('?', 0, 6);
  ctx.fillText('?', 0, 6);
  ctx.restore();

  ctx.fillStyle = '#fffbeb';
  ctx.font = '800 22px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('DRAW CARD', w / 2, h - 36);
}

function drawCommunityArtwork(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#14b8a6');
  grad.addColorStop(1, '#0284c7');
  ctx.fillStyle = grad;
  ctx.fillRect(10, 10, w - 20, h - 20);

  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 8;
  ctx.font = '900 25px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.strokeText("SAVTA'S SECRET", w / 2, 54);
  ctx.fillText("SAVTA'S SECRET", w / 2, 54);

  // Cartoon chef toque emblem inside cream circle
  ctx.save();
  ctx.translate(w / 2, h / 2 + 8);
  ctx.beginPath();
  ctx.arc(0, 0, 68, 0, Math.PI * 2);
  ctx.fillStyle = '#fffbeb';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#3b1f12';
  ctx.stroke();

  // Puffy chef hat
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#3b1f12';
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.arc(-20, -10, 18, 0, Math.PI * 2);
  ctx.arc(0, -18, 22, 0, Math.PI * 2);
  ctx.arc(20, -10, 18, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  roundRectPath(ctx, -24, 0, 48, 28, 6);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.stroke();

  // Mediterranean teal chef band
  ctx.fillStyle = '#0ea5e9';
  ctx.fillRect(-22, 16, 44, 10);
  ctx.restore();

  ctx.fillStyle = '#ecfeff';
  ctx.font = '800 22px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
  ctx.fillText('SAVTA CHEST', w / 2, h - 36);
}

function drawCornerArtwork(ctx: CanvasRenderingContext2D, tile: BoardTile, size: number): void {
  ctx.fillStyle = '#fff7e6';
  ctx.fillRect(12, 12, size - 24, size - 24);

  if (tile.type === 'go') {
    // Tahana Merkazit (GO)
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#fef3c7');
    grad.addColorStop(1, '#fde68a');
    ctx.fillStyle = grad;
    ctx.fillRect(14, 14, size - 28, size - 28);

    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(-Math.PI / 4);

    ctx.font = '900 32px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#dc2626';
    ctx.strokeStyle = '#3b1f12';
    ctx.lineWidth = 7;
    ctx.strokeText('TAHANA MERKAZIT', 0, -48);
    ctx.fillText('TAHANA MERKAZIT', 0, -48);

    ctx.font = '900 66px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.fillStyle = '#16a34a';
    ctx.strokeText('GO!', 0, 18);
    ctx.fillText('GO!', 0, 18);

    ctx.font = '900 30px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.fillStyle = '#3b1f12';
    ctx.fillText(`COLLECT ${CURRENCY_SYMBOL}200`, 0, 68);
    ctx.restore();

    // Big red clockwise arrow along bottom
    ctx.save();
    ctx.fillStyle = '#ef4444';
    ctx.strokeStyle = '#3b1f12';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(size - 56, size - 44);
    ctx.lineTo(108, size - 44);
    ctx.lineTo(108, size - 64);
    ctx.lineTo(54, size - 36);
    ctx.lineTo(108, size - 8);
    ctx.lineTo(108, size - 28);
    ctx.lineTo(size - 56, size - 28);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  } else if (tile.type === 'jail') {
    // Misrad HaBriut (Audit): inner top-left is the cage, bottom + right is Just Visiting
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(14, 14, size - 28, size - 28);

    // Cage square in top-left (inner toward center)
    const cageSize = size * 0.64;
    ctx.fillStyle = '#f97316';
    ctx.fillRect(14, 14, cageSize, cageSize);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#3b1f12';
    ctx.strokeRect(14, 14, cageSize, cageSize);

    // Vertical jail bars
    ctx.fillStyle = '#334155';
    for (let bx = 44; bx < cageSize - 10; bx += 36) {
      ctx.fillRect(bx, 24, 10, cageSize - 20);
    }

    ctx.save();
    ctx.translate(14 + cageSize / 2, 14 + cageSize / 2);
    ctx.rotate(Math.PI / 4);
    roundRectPath(ctx, -104, -28, 208, 56, 12);
    ctx.fillStyle = '#fffbeb';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#3b1f12';
    ctx.stroke();
    ctx.font = '900 19px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#b91c1c';
    ctx.fillText('MISRAD HABRIUT', 0, 2);
    ctx.restore();

    // "JUST VISITING" along bottom and right strip
    ctx.fillStyle = '#3b1f12';
    ctx.font = '900 26px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('JUST VISITING', size * 0.52, size - 32);
  } else if (tile.type === 'freeParking') {
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#fef3c7');
    grad.addColorStop(1, '#e0f2fe');
    ctx.fillStyle = grad;
    ctx.fillRect(14, 14, size - 28, size - 28);

    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate((Math.PI * 3) / 4);
    ctx.rotate(Math.PI);

    ctx.font = '900 32px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#d97706';
    ctx.strokeStyle = '#3b1f12';
    ctx.lineWidth = 6;
    ctx.strokeText('FREE AMBA', 0, -56);
    ctx.fillText('FREE AMBA', 0, -56);
    ctx.strokeText('& CHIPS!', 0, -18);
    ctx.fillText('& CHIPS!', 0, -18);

    // Mango-gold Amba squeeze bottle + crispy chips cartoon
    roundRectPath(ctx, -28, 12, 34, 48, 10);
    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    ctx.lineWidth = 4.5;
    ctx.stroke();

    ctx.fillStyle = '#22c55e';
    ctx.fillRect(-20, 0, 18, 12);
    ctx.strokeRect(-20, 0, 18, 12);

    // Golden chips cup beside bottle
    roundRectPath(ctx, 12, 24, 24, 34, 6);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fde047';
    ctx.fillRect(14, 10, 6, 16);
    ctx.fillRect(21, 7, 6, 19);
    ctx.fillRect(28, 12, 6, 14);
    ctx.restore();
  } else {
    // Failed Health Audit (Go To Jail)
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#fee2e2');
    grad.addColorStop(1, '#fecaca');
    ctx.fillStyle = grad;
    ctx.fillRect(14, 14, size - 28, size - 28);

    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(-Math.PI / 4);

    ctx.font = '900 34px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#dc2626';
    ctx.strokeStyle = '#3b1f12';
    ctx.lineWidth = 7;
    ctx.strokeText('FAILED', 0, -52);
    ctx.fillText('FAILED', 0, -52);
    ctx.strokeText('AUDIT!', 0, -12);
    ctx.fillText('AUDIT!', 0, -12);

    // Cartoon whistle / siren circle
    ctx.beginPath();
    ctx.arc(0, 42, 34, 0, Math.PI * 2);
    ctx.fillStyle = '#facc15';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.stroke();

    ctx.font = '900 44px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.fillStyle = '#dc2626';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', 0, 44);
    ctx.restore();
  }
}

/**
 * Generates high-DPI crisp cartoon Monopoly tile artwork onto a CanvasTexture.
 * 256x384 for edge tiles, 384x384 for corner tiles.
 */
export function createTileFaceTexture(tile: BoardTile): THREE.CanvasTexture {
  const isCorner =
    tile.type === 'go' ||
    tile.type === 'jail' ||
    tile.type === 'freeParking' ||
    tile.type === 'goToJail';
  const width = isCorner ? 384 : 256;
  const height = 384;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Warm cream card base
  ctx.fillStyle = '#fff8eb';
  ctx.fillRect(0, 0, width, height);

  if (isCorner) {
    drawCornerArtwork(ctx, tile, width);
  } else if (tile.type === 'property') {
    const groupHex = tile.colorGroup ? COLOR_GROUP_HEX[tile.colorGroup] : '#f97316';

    // Top district color banner
    ctx.fillStyle = groupHex;
    ctx.fillRect(10, 10, width - 20, 86);

    // Subtle glossy highlight stripe on banner
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fillRect(16, 16, width - 32, 22);

    // Banner bottom comic line
    ctx.fillStyle = '#3b1f12';
    ctx.fillRect(10, 94, width - 20, 6);

    // Title
    ctx.fillStyle = '#3b1f12';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '900 27px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    drawWrappedText(ctx, tile.shortName, width / 2, 134, width - 32, 30, 2);

    // Cute Shawarma icon
    drawShawarmaSkewerIcon(ctx, width / 2, 238, groupHex);

    // Price pill
    drawPricePill(ctx, width / 2, 330, `${CURRENCY_SYMBOL}${tile.price ?? 0}`);
  } else if (tile.type === 'hub') {
    // Turquoise / navy transit hub banner
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(10, 10, width - 20, 74);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(10, 72, width - 20, 12);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(10, 84, width - 20, 6);

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '900 22px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.fillText('TRANSIT HUB', width / 2, 52);

    ctx.fillStyle = '#0f172a';
    ctx.font = '900 25px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    drawWrappedText(ctx, tile.shortName, width / 2, 122, width - 28, 28, 2);

    drawHubIcon(ctx, width / 2, 232, tile.index);
    drawPricePill(
      ctx,
      width / 2,
      330,
      `${CURRENCY_SYMBOL}${tile.price ?? 200}`,
      '#0f172a',
      '#e0f2fe',
    );
  } else if (tile.type === 'utility') {
    ctx.fillStyle = '#eab308';
    ctx.fillRect(10, 10, width - 20, 70);
    ctx.fillStyle = '#3b1f12';
    ctx.fillRect(10, 80, width - 20, 6);

    ctx.fillStyle = '#3b1f12';
    ctx.textAlign = 'center';
    ctx.font = '900 22px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.fillText('KITCHEN UTILITY', width / 2, 52);

    ctx.font = '900 25px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    drawWrappedText(ctx, tile.shortName, width / 2, 122, width - 28, 28, 2);

    drawUtilityIcon(ctx, width / 2, 232, tile.index);
    drawPricePill(
      ctx,
      width / 2,
      330,
      `${CURRENCY_SYMBOL}${tile.price ?? 150}`,
      '#3b1f12',
      '#fef08a',
    );
  } else if (tile.type === 'chance') {
    drawChanceArtwork(ctx, width, height);
  } else if (tile.type === 'community') {
    drawCommunityArtwork(ctx, width, height);
  } else if (tile.type === 'tax') {
    // Striped red-amber warning tag
    ctx.fillStyle = '#fef2f2';
    ctx.fillRect(10, 10, width - 20, height - 20);

    // Warning stripes at top & bottom
    for (let sx = -40; sx < width + 40; sx += 36) {
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(sx, 10);
      ctx.lineTo(sx + 18, 10);
      ctx.lineTo(sx - 12, 66);
      ctx.lineTo(sx - 30, 66);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.moveTo(sx + 18, 10);
      ctx.lineTo(sx + 36, 10);
      ctx.lineTo(sx + 6, 66);
      ctx.lineTo(sx - 12, 66);
      ctx.closePath();
      ctx.fill();
    }

    ctx.fillStyle = '#3b1f12';
    ctx.fillRect(10, 66, width - 20, 6);

    ctx.fillStyle = '#991b1b';
    ctx.textAlign = 'center';
    ctx.font = '900 27px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    drawWrappedText(ctx, tile.shortName, width / 2, 118, width - 28, 30, 2);

    // Coin stack / warning emblem
    ctx.beginPath();
    ctx.arc(width / 2, 226, 48, 0, Math.PI * 2);
    ctx.fillStyle = '#fee2e2';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#991b1b';
    ctx.stroke();

    ctx.font = '900 54px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
    ctx.fillStyle = '#dc2626';
    ctx.textBaseline = 'middle';
    ctx.fillText(CURRENCY_SYMBOL, width / 2, 228);

    drawPricePill(
      ctx,
      width / 2,
      326,
      `PAY ${CURRENCY_SYMBOL}${tile.taxAmount ?? 100}`,
      '#991b1b',
      '#fef2f2',
    );
  }

  // Outer comic dark-brown frame
  ctx.lineWidth = 12;
  ctx.strokeStyle = '#3b1f12';
  ctx.strokeRect(6, 6, width - 12, height - 12);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Sunny warm cream, terracotta & Mediterranean blue checkered plaza texture.
 */
export function createCheckeredPlazaTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cells = 8;
  const cellSize = size / cells;

  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      const isWarm = (row + col) % 2 === 0;
      const isMedBlueAccent = !isWarm && row % 3 === 1 && col % 3 === 1;
      ctx.fillStyle = isWarm ? '#fdf0d5' : isMedBlueAccent ? '#38bdf8' : '#e08b5f';
      ctx.fillRect(col * cellSize, row * cellSize, cellSize, cellSize);

      if (isMedBlueAccent) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.beginPath();
        ctx.arc(
          col * cellSize + cellSize / 2,
          row * cellSize + cellSize / 2,
          cellSize * 0.22,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }

      // Subtle tile bevel grout
      ctx.strokeStyle = 'rgba(59, 31, 18, 0.12)';
      ctx.lineWidth = 4;
      ctx.strokeRect(col * cellSize + 2, row * cellSize + 2, cellSize - 4, cellSize - 4);
    }
  }

  // Subtle radial warm spotlight in center
  const rad = ctx.createRadialGradient(size / 2, size / 2, 30, size / 2, size / 2, size * 0.55);
  rad.addColorStop(0, 'rgba(255, 248, 220, 0.25)');
  rad.addColorStop(1, 'rgba(59, 31, 18, 0.08)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 16;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Warm butcher-block cutting board wood grain texture for the surrounding kitchen countertop.
 */
export function createWoodTableTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const planks = 8;
  const plankH = size / planks;
  const tones = [
    '#c9834b',
    '#be7740',
    '#d49057',
    '#b56c38',
    '#cf894f',
    '#c27a44',
    '#d8965d',
    '#b8703b',
  ];

  for (let p = 0; p < planks; p++) {
    const y = p * plankH;
    ctx.fillStyle = tones[p % tones.length];
    ctx.fillRect(0, y, size, plankH);

    // Subtle wood grain waves
    ctx.strokeStyle = 'rgba(72, 35, 12, 0.16)';
    ctx.lineWidth = 2;
    for (let g = 0; g < 6; g++) {
      const gy = y + 6 + g * ((plankH - 12) / 5);
      ctx.beginPath();
      ctx.moveTo(0, gy);
      for (let x = 0; x <= size; x += 64) {
        const wave = Math.sin((x / size) * Math.PI * 2 + p * 1.3 + g) * 2.5;
        ctx.lineTo(x, gy + wave);
      }
      ctx.stroke();
    }

    // Plank seam
    ctx.fillStyle = 'rgba(59, 31, 18, 0.35)';
    ctx.fillRect(0, y + plankH - 3, size, 3);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 2);
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Chunky ivory cartoon die face with rounded dark-brown pips (red single pip on 1).
 */
export function createDiceFaceTexture(pips: number): THREE.CanvasTexture {
  const clamped = Math.max(1, Math.min(6, Math.round(pips)));
  const cached = cachedDiceTextures.get(clamped);
  if (cached) return cached;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Dark espresso beveled outer rim
  ctx.fillStyle = '#d9c3a5';
  ctx.fillRect(0, 0, size, size);

  roundRectPath(ctx, 10, 10, size - 20, size - 20, 38);
  ctx.fillStyle = '#fff9ee';
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#3b1f12';
  ctx.stroke();

  const positions: Record<number, Array<[number, number]>> = {
    1: [[0.5, 0.5]],
    2: [
      [0.28, 0.28],
      [0.72, 0.72],
    ],
    3: [
      [0.26, 0.26],
      [0.5, 0.5],
      [0.74, 0.74],
    ],
    4: [
      [0.28, 0.28],
      [0.72, 0.28],
      [0.28, 0.72],
      [0.72, 0.72],
    ],
    5: [
      [0.26, 0.26],
      [0.74, 0.26],
      [0.5, 0.5],
      [0.26, 0.74],
      [0.74, 0.74],
    ],
    6: [
      [0.28, 0.24],
      [0.72, 0.24],
      [0.28, 0.5],
      [0.72, 0.5],
      [0.28, 0.76],
      [0.72, 0.76],
    ],
  };

  const radius = clamped === 1 ? 30 : 21;
  for (const [nx, ny] of positions[clamped]) {
    const px = nx * size;
    const py = ny * size;

    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fillStyle = clamped === 1 ? '#dc2626' : '#3b1f12';
    ctx.fill();

    // Tiny glossy highlight dot
    ctx.beginPath();
    ctx.arc(px - radius * 0.28, py - radius * 0.28, radius * 0.22, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  cachedDiceTextures.set(clamped, texture);
  return texture;
}

/**
 * Creates a crisp cartoon floating popup text sprite texture.
 */
export function createFloatingTextTexture(
  text: string,
  accentColor = '#facc15',
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.font = '900 54px "Fredoka", "Nunito", ui-rounded, system-ui, sans-serif';
  const metrics = ctx.measureText(text);
  const pillW = Math.min(484, Math.max(180, metrics.width + 72));
  const pillH = 92;
  const x = (canvas.width - pillW) / 2;
  const y = (canvas.height - pillH) / 2;

  // Drop shadow
  roundRectPath(ctx, x, y + 8, pillW, pillH, 42);
  ctx.fillStyle = '#3b1f12';
  ctx.fill();

  // Main pill
  roundRectPath(ctx, x, y, pillW, pillH, 42);
  ctx.fillStyle = '#fff8eb';
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#3b1f12';
  ctx.stroke();

  // Text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 8;
  ctx.strokeStyle = '#3b1f12';
  ctx.strokeText(text, canvas.width / 2, canvas.height / 2 + 2, pillW - 36);
  ctx.fillStyle = accentColor;
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2, pillW - 36);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
