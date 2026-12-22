import { encode } from "uqr";

/** The modules of a QR code: true is dark. The caller adds the 4-module quiet zone. */
export function qrMatrix(text: string): boolean[][] {
  return encode(text, { ecc: "M", border: 0 }).data;
}
