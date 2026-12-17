import { describe, expect, it } from "vitest";
import {
  computeEditedFields,
  convertThaiYearToGregorian,
  detectMagicMime,
  findMatchingBills,
  MAX_DOCUMENT_BYTES,
  sanitizeFilename,
  suggestCategoryFromDocumentType,
  validateDocumentBytes,
  validateExtractionPayload,
} from "../../lib/receipt-ocr";
import {
  computeUserFixRate,
  evaluateReceiptPredictions,
  type EvalCaseResult,
} from "../../lib/receipt-eval";

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const VALID_PDF = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page >> endobj\n%%EOF",
);

describe("C-28 document magic-byte & safety validation", () => {
  it("accepts JPEG, PNG, and clean PDF via magic bytes regardless of filename", () => {
    expect(detectMagicMime(VALID_JPEG)).toBe("image/jpeg");
    expect(detectMagicMime(VALID_PNG)).toBe("image/png");
    expect(detectMagicMime(VALID_PDF)).toBe("application/pdf");

    expect(validateDocumentBytes(VALID_JPEG)).toMatchObject({
      ok: true,
      mimeType: "image/jpeg",
    });
    expect(validateDocumentBytes(VALID_PNG)).toMatchObject({
      ok: true,
      mimeType: "image/png",
    });
    expect(validateDocumentBytes(VALID_PDF)).toMatchObject({
      ok: true,
      mimeType: "application/pdf",
      pageCount: 1,
    });
  });

  it("rejects empty, oversized, and spoofed non-supported files with explicit reasons", () => {
    expect(validateDocumentBytes(new Uint8Array(0))).toMatchObject({
      ok: false,
      code: "empty_file",
    });

    const htmlPretendingToBePdf = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    expect(validateDocumentBytes(htmlPretendingToBePdf)).toMatchObject({
      ok: false,
      code: "unsupported_type",
    });

    const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00]); // MZ header
    expect(validateDocumentBytes(exeBytes)).toMatchObject({
      ok: false,
      code: "unsupported_type",
    });

    const oversized = new Uint8Array(MAX_DOCUMENT_BYTES + 1);
    oversized.set(VALID_PNG);
    expect(validateDocumentBytes(oversized)).toMatchObject({
      ok: false,
      code: "file_too_large",
    });
  });

  it("rejects encrypted PDFs, JavaScript PDFs, and PDFs over the page limit", () => {
    const encryptedPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Encrypt 2 0 R >> endobj");
    expect(validateDocumentBytes(encryptedPdf)).toMatchObject({
      ok: false,
      code: "pdf_encrypted",
    });

    const jsPdf = new TextEncoder().encode(
      "%PDF-1.7\n1 0 obj << /Type /Page /AA << /O << /S /JavaScript /JS (app.alert(1)) >> >> >> endobj",
    );
    expect(validateDocumentBytes(jsPdf)).toMatchObject({
      ok: false,
      code: "pdf_javascript",
    });

    const manyPages = new TextEncoder().encode(
      "%PDF-1.4\n" + Array.from({ length: 12 }, (_, i) => `${i + 1} 0 obj << /Type /Page >> endobj\n`).join(""),
    );
    expect(validateDocumentBytes(manyPages)).toMatchObject({
      ok: false,
      code: "pdf_too_many_pages",
    });
  });

  it("sanitizes dangerous filenames", () => {
    expect(sanitizeFilename("../../etc/passwd\0.pdf")).toBe(".._.._etc_passwd_.pdf");
    expect(sanitizeFilename("   ")).toBe("document");
  });
});

describe("C-30 & C-31 OCR payload validation, uncertainty flags, and paid-date rule", () => {
  it("validates well-formed extraction with confidence and quoted source text", () => {
    const outcome = validateExtractionPayload({
      name: { value: "Netflix", confidence: 0.96, evidence: "Netflix Standard Plan", page: 1 },
      amountInMinorUnits: { value: 34900, confidence: 0.98, evidence: "Total: THB 349.00", page: 1 },
      currency: { value: "THB", confidence: 0.99, evidence: "THB 349.00", page: 1 },
      cycle: { value: "monthly", confidence: 0.91, evidence: "Billed monthly", page: 1 },
      dueDate: { value: "2027-01-15", confidence: 0.9, evidence: "Next billing date: 15 Jan 2027", page: 1 },
      paidDate: { value: "2026-12-15", confidence: 0.94, evidence: "Paid on 15 Dec 2026", page: 1 },
      trialEndDate: { value: null, confidence: 0, evidence: null },
      documentType: { value: "receipt", confidence: 0.95, evidence: "Payment Receipt", page: 1 },
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.name).toBe("Netflix");
    expect(outcome.data.amountInMinorUnits).toBe(34900);
    expect(outcome.data.currency).toBe("THB");
    expect(outcome.data.dueDate).toBe("2027-01-15");
    expect(outcome.data.paidDate).toBe("2026-12-15");
    expect(outcome.data.trialEndDate).toBeNull();
    expect(outcome.data.fieldsMeta.name.uncertain).toBe(false);
    expect(outcome.data.fieldsMeta.name.evidence).toBe("Netflix Standard Plan");
    expect(outcome.data.fieldsMeta.trialEndDate.uncertain).toBe(false);
  });

  it("marks low-confidence, missing-evidence, and rule-violating fields as uncertain", () => {
    const outcome = validateExtractionPayload({
      name: { value: "Cloud Storage", confidence: 0.62, evidence: "Cl0ud St0rage" },
      amountInMinorUnits: { value: -500, confidence: 0.9, evidence: "-5.00" },
      currency: { value: "EUR", confidence: 0.95, evidence: "EUR 9.99" },
      cycle: { value: "monthly", confidence: 0.85, evidence: null },
      dueDate: { value: "2026-02-30", confidence: 0.88, evidence: "30 Feb 2026" },
      paidDate: { value: "2026-12-15", confidence: 0.92, evidence: "Paid 2026-12-15" },
      documentType: { value: "receipt", confidence: 0.9, evidence: "Receipt" },
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.name).toBe("Cloud Storage");
    expect(outcome.data.fieldsMeta.name).toMatchObject({
      uncertain: true,
      uncertaintyReason: "low_confidence",
    });
    expect(outcome.data.amountInMinorUnits).toBeNull();
    expect(outcome.data.fieldsMeta.amountInMinorUnits).toMatchObject({
      uncertain: true,
      uncertaintyReason: "invalid_amount",
    });
    expect(outcome.data.currency).toBeNull();
    expect(outcome.data.fieldsMeta.currency).toMatchObject({
      uncertain: true,
      uncertaintyReason: "unsupported_currency",
    });
    expect(outcome.data.fieldsMeta.cycle).toMatchObject({
      uncertain: true,
      uncertaintyReason: "missing_evidence",
    });
    expect(outcome.data.dueDate).toBeNull();
    expect(outcome.data.fieldsMeta.dueDate).toMatchObject({
      uncertain: true,
      uncertaintyReason: "invalid_date",
    });
  });

  it("prevents a paid date alone from silently becoming next dueDate (C-31)", () => {
    const outcome = validateExtractionPayload({
      name: { value: "Spotify", confidence: 0.95, evidence: "Spotify Premium" },
      amountInMinorUnits: { value: 13900, confidence: 0.95, evidence: "139.00 THB" },
      currency: { value: "THB", confidence: 0.95, evidence: "THB" },
      dueDate: { value: "2026-12-10", confidence: 0.8, evidence: "Paid on 2026-12-10" },
      paidDate: { value: "2026-12-10", confidence: 0.95, evidence: "Paid on 2026-12-10" },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.paidDate).toBe("2026-12-10");
    expect(outcome.data.dueDate).toBeNull();
    expect(outcome.data.fieldsMeta.dueDate).toMatchObject({
      uncertain: true,
      uncertaintyReason: "paid_date_not_due_date",
    });
  });

  it("rejects non-object or malformed schema outputs", () => {
    expect(validateExtractionPayload(null)).toMatchObject({ ok: false, code: "invalid_schema" });
    expect(validateExtractionPayload("not json")).toMatchObject({ ok: false, code: "invalid_schema" });
    expect(
      validateExtractionPayload({
        name: { value: "Test", confidence: 2.5, evidence: "Test" },
      }),
    ).toMatchObject({ ok: false, code: "invalid_schema" });
  });

  it("matches existing bills and computes edited fields for C-31 / C-32", () => {
    const matches = findMatchingBills(
      { name: "Spotify Premium", currency: "THB", cycle: "monthly", amountInMinorUnits: 13900 },
      [
        {
          id: "b1",
          name: "Spotify",
          amountInMinorUnits: 13900,
          currency: "THB",
          cycle: "monthly",
          nextBillingDate: "2027-01-10",
          version: 2,
        },
        {
          id: "b2",
          name: "Car Tax",
          amountInMinorUnits: 115500,
          currency: "THB",
          cycle: "annual",
          nextBillingDate: "2027-06-01",
          version: 1,
        },
      ],
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].subscriptionId).toBe("b1");
    expect(matches[0].reasons).toContain("Matching name");

    const diff = computeEditedFields(
      {
        name: "Spotify",
        amountInMinorUnits: 13900,
        currency: "THB",
        cycle: "monthly",
        dueDate: null,
        paidDate: "2026-12-10",
        trialEndDate: null,
      },
      {
        name: "Spotify",
        amountInMinorUnits: 14900,
        currency: "THB",
        cycle: "monthly",
        nextBillingDate: "2027-01-10",
        paidOn: "2026-12-10",
        trialEndDate: null,
      },
    );
    expect(diff.editedFields).toEqual(["amountInMinorUnits", "dueDate"]);
    expect(diff.totalFieldsReviewed).toBe(7);

    expect(convertThaiYearToGregorian(2569)).toBe(2026);
    expect(convertThaiYearToGregorian(2026)).toBe(2026);
    expect(suggestCategoryFromDocumentType("vehicle_tax")).toBe("vehicle");
    expect(suggestCategoryFromDocumentType("insurance_policy")).toBe("insurance_health");
  });
});

describe("C-32 receipt evaluation & user fix-rate metrics", () => {
  it("computes per-field accuracy, correct-empty rate, and hallucination count", () => {
    const cases: EvalCaseResult[] = [
      {
        id: "th-1",
        language: "th",
        documentType: "receipt",
        expected: {
          name: "Netflix",
          amountInMinorUnits: 34900,
          currency: "THB",
          cycle: "monthly",
          dueDate: null,
          paidDate: "2026-12-10",
          trialEndDate: null,
          documentType: "receipt",
        },
        predicted: {
          name: "Netflix",
          amountInMinorUnits: 34900,
          currency: "THB",
          cycle: "monthly",
          dueDate: null,
          paidDate: "2026-12-10",
          trialEndDate: null,
          documentType: "receipt",
        },
      },
      {
        id: "en-1",
        language: "en",
        documentType: "insurance_policy",
        expected: {
          name: "SafeDrive Insurance",
          amountInMinorUnits: 1800000,
          currency: "THB",
          cycle: "annual",
          dueDate: "2027-08-01",
          paidDate: null,
          trialEndDate: null,
          documentType: "insurance_policy",
        },
        predicted: {
          name: "SafeDrive Insurance",
          amountInMinorUnits: 1800000,
          currency: "THB",
          cycle: "annual",
          dueDate: "2027-08-01",
          paidDate: "2026-08-01", // hallucinated!
          trialEndDate: null,
          documentType: "insurance_policy",
        },
      },
    ];

    const report = evaluateReceiptPredictions(cases);
    expect(report.totalDocuments).toBe(2);
    expect(report.totalFields).toBe(16);
    expect(report.hallucinationCount).toBe(1);
    expect(report.correctEmptyRate).toBe(0.75); // 3 correct empty / 4 total empty
    expect(report.overallAccuracy).toBe(0.9375); // 15 / 16
    expect(report.referenceFixRate).toBe(0.0714); // 1 edit across 14 reviewable fields
    expect(report.byLanguage.th.overallAccuracy).toBe(1);
    expect(report.byLanguage.en.overallAccuracy).toBe(0.875);
  });

  it("computes user fix-rate from candidate decisions", () => {
    const stats = computeUserFixRate([
      { editedFields: ["dueDate"], totalFieldsReviewed: 6 },
      { editedFields: [], totalFieldsReviewed: 6 },
      { editedFields: ["amountInMinorUnits", "dueDate"], totalFieldsReviewed: 7 },
    ]);
    expect(stats.decisionsCount).toBe(3);
    expect(stats.editedFieldsCount).toBe(3);
    expect(stats.totalFieldsReviewed).toBe(19);
    expect(stats.fixRate).toBe(Math.round((3 / 19) * 10000) / 10000);
    expect(stats.byField).toEqual({ dueDate: 2, amountInMinorUnits: 1 });
  });
});
