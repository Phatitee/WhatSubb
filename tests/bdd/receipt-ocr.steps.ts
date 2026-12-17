import assert from "node:assert/strict";
import { Then, When } from "@cucumber/cucumber";
import { DeterministicFakeOcrExtractor } from "../../apps/api/src/receipts/ocr-adapter";
import { buildSyntheticDocumentBytes } from "../../eval/receipts/fixtures";
import {
  validateDocumentBytes,
  validateExtractionPayload,
  type DocumentValidationResult,
  type ExtractionFieldKey,
  type ValidatedExtraction,
} from "../../lib/receipt-ocr";
import { runReceiptEvaluation } from "../../scripts/eval-receipts";

interface ReceiptBddWorld {
  docValidation?: DocumentValidationResult;
  extracted?: ValidatedExtraction;
  evalResult?: Awaited<ReturnType<typeof runReceiptEvaluation>>;
}

When(
  "I validate a {string} document named {string} with synthetic text {string}",
  function (
    this: ReceiptBddWorld,
    format: string,
    _filename: string,
    text: string,
  ) {
    const { bytes } = buildSyntheticDocumentBytes(
      format as "pdf" | "png" | "jpeg",
      text,
    );
    this.docValidation = validateDocumentBytes(bytes);
  },
);

When(
  "I validate a fake file named {string} containing {string}",
  function (this: ReceiptBddWorld, _filename: string, content: string) {
    this.docValidation = validateDocumentBytes(Buffer.from(content, "utf8"));
  },
);

Then(
  "the document is accepted as {string}",
  function (this: ReceiptBddWorld, expectedMime: string) {
    assert.ok(this.docValidation?.ok, "Expected document to be accepted");
    assert.equal(this.docValidation.mimeType, expectedMime);
  },
);

Then(
  "the document is rejected with code {string} and a reason",
  function (this: ReceiptBddWorld, expectedCode: string) {
    assert.ok(this.docValidation && !this.docValidation.ok, "Expected rejection");
    assert.equal(this.docValidation.code, expectedCode);
    assert.ok(this.docValidation.reason.length > 0);
  },
);

When(
  "I extract fields from a synthetic Thai receipt:",
  async function (this: ReceiptBddWorld, docText: string) {
    const extractor = new DeterministicFakeOcrExtractor();
    const { bytes, mimeType } = buildSyntheticDocumentBytes("pdf", docText);
    const raw = await extractor.extract({
      documentId: "bdd-doc",
      mimeType,
      bytes,
      filename: "bdd-receipt.pdf",
    });
    const validated = validateExtractionPayload(raw.rawPayload);
    assert.ok(validated.ok, "Expected valid extraction schema");
    this.extracted = validated.data;
  },
);

Then(
  "the extracted name is {string} with quoted source text",
  function (this: ReceiptBddWorld, expectedName: string) {
    assert.equal(this.extracted?.name, expectedName);
    assert.ok(
      this.extracted?.fieldsMeta.name.evidence &&
        this.extracted.fieldsMeta.name.evidence.length > 0,
      "Expected quoted source text for name",
    );
  },
);

Then(
  "the extracted amount is {int} in {string}",
  function (this: ReceiptBddWorld, minorUnits: number, currency: string) {
    assert.equal(this.extracted?.amountInMinorUnits, minorUnits);
    assert.equal(this.extracted?.currency, currency);
  },
);

Then(
  "the extracted paid date is {string}",
  function (this: ReceiptBddWorld, expected: string) {
    assert.equal(this.extracted?.paidDate, expected);
  },
);

Then("the extracted due date is empty", function (this: ReceiptBddWorld) {
  assert.equal(this.extracted?.dueDate, null);
});

Then(
  "the extracted due date is {string}",
  function (this: ReceiptBddWorld, expected: string) {
    assert.equal(this.extracted?.dueDate, expected);
  },
);

Then("the extracted cycle is empty", function (this: ReceiptBddWorld) {
  assert.equal(this.extracted?.cycle, null);
});

Then(
  "the extracted field {string} is marked uncertain",
  function (this: ReceiptBddWorld, field: string) {
    const meta = this.extracted?.fieldsMeta[field as ExtractionFieldKey];
    assert.equal(meta?.uncertain, true);
  },
);

When(
  "I run the synthetic receipt OCR evaluation set",
  async function (this: ReceiptBddWorld) {
    const extractor = new DeterministicFakeOcrExtractor();
    this.evalResult = await runReceiptEvaluation(extractor);
  },
);

Then(
  "the evaluation covers at least {int} Thai and {int} English documents",
  function (this: ReceiptBddWorld, minTh: number, minEn: number) {
    assert.ok(this.evalResult);
    assert.ok(this.evalResult.report.byLanguage.th.documents >= minTh);
    assert.ok(this.evalResult.report.byLanguage.en.documents >= minEn);
  },
);

Then(
  "the overall accuracy is {int} percent with {int} percent correct-empty rate and {int} hallucinations",
  function (
    this: ReceiptBddWorld,
    expectedAcc: number,
    expectedEmpty: number,
    expectedHalluc: number,
  ) {
    assert.ok(this.evalResult);
    assert.equal(
      Math.round(this.evalResult.report.overallAccuracy * 100),
      expectedAcc,
    );
    assert.equal(
      Math.round((this.evalResult.report.correctEmptyRate ?? 0) * 100),
      expectedEmpty,
    );
    assert.equal(this.evalResult.report.hallucinationCount, expectedHalluc);
  },
);
