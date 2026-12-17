import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";
import type { SupportedDocumentMime } from "../../lib/receipt-ocr";
import type { SyntheticReceiptFixture } from "./fixtures";

const resolvePackageFile = createRequire(import.meta.url).resolve;
const mimeTypes = {
  pdf: "application/pdf",
  png: "image/png",
  jpeg: "image/jpeg",
} satisfies Record<SyntheticReceiptFixture["format"], SupportedDocumentMime>;

async function receiptFontCss() {
  const fonts = await Promise.all(["thai", "latin"].map(async (script) => {
    const file = resolvePackageFile(
      `@fontsource-variable/noto-sans-thai/files/noto-sans-thai-${script}-wght-normal.woff2`,
    );
    const base64 = (await readFile(file)).toString("base64");
    return `@font-face { font-family: Receipt-${script}; src: url(data:font/woff2;base64,${base64}); }`;
  }));
  return fonts.join("\n");
}

export async function renderSyntheticReceipts(fixtures: readonly SyntheticReceiptFixture[]) {
  const fontCss = await receiptFontCss();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 840, height: 620 } });
    const documents = [];
    for (const fixture of fixtures) {
      await page.setContent(`<!doctype html><html lang="${fixture.language}"><meta charset="utf-8">
        <style>
          ${fontCss}
          @page { size: A5; margin: 0; }
          body { margin: 0; background: white; color: #17211c; }
          article {
            box-sizing: border-box; border-top: 10px solid #254f3d; padding: 40px;
            font: 20px/1.8 Receipt-thai, Receipt-latin, sans-serif; white-space: pre-wrap;
          }
        </style><article></article></html>`);
      await page.locator("article").evaluate((element, text) => {
        element.textContent = text;
      }, fixture.syntheticText);
      await page.evaluate(() => document.fonts.ready);
      const bytes = fixture.format === "pdf"
        ? await page.pdf({ printBackground: true, preferCSSPageSize: true })
        : await page.screenshot({ type: fixture.format });
      documents.push({ bytes, mimeType: mimeTypes[fixture.format] });
    }
    return documents;
  } finally {
    await browser.close();
  }
}
