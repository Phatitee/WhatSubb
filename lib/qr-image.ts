import { encode } from "uqr";
import type { ShareQr } from "./splits-api";
import { bahtAmount, thaiPeriod } from "./splits";

/** The modules of a QR code: true is dark. The caller adds the 4-module quiet zone. */
export function qrMatrix(text: string): boolean[][] {
  return encode(text, { ecc: "M", border: 0 }).data;
}

const WIDTH = 1080;
const HEIGHT = 1440;
const FONT = '"Noto Sans Thai Variable", "Plus Jakarta Sans", system-ui, sans-serif';

/** Shortens text to fit a width, by whole characters so Thai vowels and tone marks stay attached. */
function fit(context: CanvasRenderingContext2D, text: string, width: number): string {
  if (context.measureText(text).width <= width) return text;
  const characters = Array.from(new Intl.Segmenter("th", { granularity: "grapheme" }).segment(text), (s) => s.segment);
  while (characters.length && context.measureText(characters.join("") + "…").width > width) characters.pop();
  return characters.join("") + "…";
}

/**
 * Draws the picture a friend receives: service, billing period, amount, QR and the owner's
 * display name. It is made in the browser, so the PromptPay number goes to no QR service.
 */
export async function shareQrFile(qr: ShareQr): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is not available");
  // Thai glyphs come from a web font; without this the first picture could use a fallback font.
  await Promise.all([600, 800].map((weight) => document.fonts?.load(`${weight} 48px ${FONT}`, "กA1").catch(() => [])));

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, WIDTH, HEIGHT);
  context.textAlign = "center";
  const line = (text: string, y: number, weight: number, size: number, color = "#0d140e") => {
    context.font = `${weight} ${size}px ${FONT}`;
    context.fillStyle = color;
    context.fillText(fit(context, text, WIDTH - 120), WIDTH / 2, y);
  };
  line(qr.service, 122, 800, 62);
  line(thaiPeriod(qr.cycle, qr.dueDate), 192, 600, 42, "#4d594f");
  line(`${bahtAmount(qr.amountInMinorUnits)} บาท`, 312, 800, 92);

  // Whole pixels per module and a quiet zone of 4 modules keep the edges sharp for scanners.
  const matrix = qrMatrix(qr.payload);
  const modules = matrix.length + 8;
  const scale = Math.floor(860 / modules);
  const side = modules * scale;
  const left = Math.round((WIDTH - side) / 2);
  const top = 350;
  context.fillStyle = "#000000";
  matrix.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) context.fillRect(left + (x + 4) * scale, top + (y + 4) * scale, scale, scale);
    }),
  );
  line(`พร้อมเพย์ของ ${qr.displayName}`, top + side + 62, 800, 46);
  line("ตรวจชื่อผู้รับและยอดเงินก่อนโอน", top + side + 122, 600, 34, "#4d594f");

  // Not toBlob: Chromium encodes that in idle time, so a busy page waits seconds for the picture.
  const [header, data] = canvas.toDataURL("image/png").split(",");
  if (header !== "data:image/png;base64") throw new Error("The QR image could not be made");
  const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
  return new File([bytes], `promptpay-qr-${qr.dueDate}.png`, { type: "image/png" });
}
