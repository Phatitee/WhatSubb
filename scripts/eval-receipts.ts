import {
  DeterministicFakeOcrExtractor,
  GeminiVisionOcrExtractor,
  type OcrExtractor,
} from "../apps/api/src/receipts/ocr-adapter";
import {
  buildSyntheticDocumentBytes,
  SYNTHETIC_RECEIPT_EVAL_SET,
} from "../eval/receipts/fixtures";
import {
  evaluateReceiptPredictions,
  extractionToEvalAnswer,
  type EvalCaseResult,
} from "../lib/receipt-eval";
import {
  validateDocumentBytes,
  validateExtractionPayload,
} from "../lib/receipt-ocr";

function pct(value: number | null): string {
  if (value === null) return "n/a";
  return `${(value * 100).toFixed(1)}%`;
}

function selectExtractor(args: string[]): OcrExtractor {
  const providerArg = args.find((a) => a.startsWith("--provider="))?.split("=")[1];
  const provider = (providerArg ?? process.env.RECEIPT_OCR_PROVIDER ?? "fake")
    .trim()
    .toLowerCase();

  if (provider === "fake") {
    return new DeterministicFakeOcrExtractor();
  }
  if (provider === "gemini") {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "GEMINI_API_KEY is required when running eval with --provider=gemini",
      );
    }
    return new GeminiVisionOcrExtractor({
      apiKey,
      modelId: process.env.RECEIPT_OCR_MODEL || "gemini-2.5-flash",
    });
  }
  throw new Error(`Unsupported eval provider: ${provider}`);
}

export async function runReceiptEvaluation(extractor: OcrExtractor) {
  const results: EvalCaseResult[] = [];
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (const fixture of SYNTHETIC_RECEIPT_EVAL_SET) {
    const { bytes, mimeType } = buildSyntheticDocumentBytes(
      fixture.format,
      fixture.syntheticText,
    );
    const fileCheck = validateDocumentBytes(bytes);
    if (!fileCheck.ok) {
      throw new Error(`Fixture ${fixture.id} failed file validation: ${fileCheck.reason}`);
    }

    const raw = await extractor.extract({
      documentId: fixture.id,
      mimeType,
      bytes,
      filename: fixture.filename,
    });
    totalInputTokens += raw.inputTokens ?? 0;
    totalOutputTokens += raw.outputTokens ?? 0;

    const validated = validateExtractionPayload(raw.rawPayload);
    if (!validated.ok) {
      throw new Error(`Fixture ${fixture.id} failed schema validation: ${validated.reason}`);
    }

    results.push({
      id: fixture.id,
      language: fixture.language,
      documentType: fixture.documentType,
      expected: fixture.reference,
      predicted: extractionToEvalAnswer(validated.data),
    });
  }

  const report = evaluateReceiptPredictions(results);
  return {
    provider: extractor.providerName,
    modelId: extractor.modelId,
    promptVersion: extractor.promptVersion,
    totalInputTokens,
    totalOutputTokens,
    report,
    results,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const extractor = selectExtractor(args);
  const output = await runReceiptEvaluation(extractor);

  if (asJson) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  const { report } = output;
  console.log("WhatSubb C-32 Receipt OCR Evaluation Report");
  console.log("===========================================");
  console.log(
    `Provider: ${output.provider} | Model: ${output.modelId} | Prompt: ${output.promptVersion}`,
  );
  console.log(
    `Documents: ${report.totalDocuments} (TH: ${report.byLanguage.th.documents}, EN: ${report.byLanguage.en.documents})`,
  );
  console.log(
    `Overall field accuracy: ${pct(report.overallAccuracy)} | Correct-empty rate: ${pct(report.correctEmptyRate)} | Hallucinations: ${report.hallucinationCount}`,
  );
  console.log(
    `Tokens (synthetic/reported): input=${output.totalInputTokens}, output=${output.totalOutputTokens}`,
  );
  console.log("");
  console.log("Per-field accuracy:");
  console.log(
    "Field".padEnd(20) +
      "Accuracy".padStart(10) +
      "Correct".padStart(9) +
      "Wrong".padStart(7) +
      "EmptyOK".padStart(9) +
      "Missed".padStart(8) +
      "Halluc.".padStart(9) +
      "EmptyRate".padStart(11),
  );
  console.log("-".repeat(83));
  for (const row of report.perField) {
    console.log(
      row.field.padEnd(20) +
        pct(row.accuracy).padStart(10) +
        String(row.correct).padStart(9) +
        String(row.incorrect).padStart(7) +
        String(row.correctEmpty).padStart(9) +
        String(row.missedEmpty).padStart(8) +
        String(row.hallucinatedNonNull).padStart(9) +
        pct(row.correctEmptyRate).padStart(11),
    );
  }
  console.log("");
  console.log("By language:");
  console.log(
    `  TH (${report.byLanguage.th.documents} docs): accuracy=${pct(report.byLanguage.th.overallAccuracy)}, correct-empty=${pct(report.byLanguage.th.correctEmptyRate)}`,
  );
  console.log(
    `  EN (${report.byLanguage.en.documents} docs): accuracy=${pct(report.byLanguage.en.overallAccuracy)}, correct-empty=${pct(report.byLanguage.en.correctEmptyRate)}`,
  );
  console.log("");
  console.log("By document type:");
  for (const [docType, stats] of Object.entries(report.byDocumentType)) {
    console.log(
      `  ${docType} (${stats.documents} docs): accuracy=${pct(stats.overallAccuracy)}, correct-empty=${pct(stats.correctEmptyRate)}`,
    );
  }
  console.log("");
  console.log(
    "Live user fix-rate metric: tracked per account in candidate_decisions and exposed via GET /api/v1/receipts/metrics.",
  );
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] &&
  process.argv[1].endsWith("eval-receipts.ts");

if (isDirectRun) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
