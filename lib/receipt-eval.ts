import type { BillingCycle } from "./bills";
import type { DocumentType, ValidatedExtraction } from "./receipt-ocr";

export const EVAL_FIELD_KEYS = [
  "name",
  "amountInMinorUnits",
  "currency",
  "cycle",
  "dueDate",
  "paidDate",
  "trialEndDate",
  "documentType",
] as const;

export type EvalFieldKey = (typeof EVAL_FIELD_KEYS)[number];

export interface EvalReferenceAnswer {
  name: string | null;
  amountInMinorUnits: number | null;
  currency: "THB" | "USD" | null;
  cycle: BillingCycle | null;
  dueDate: string | null;
  paidDate: string | null;
  trialEndDate: string | null;
  documentType: DocumentType | null;
}

export interface EvalCaseResult {
  id: string;
  language: "th" | "en";
  documentType: DocumentType;
  expected: EvalReferenceAnswer;
  predicted: EvalReferenceAnswer;
}

export interface FieldAccuracyStats {
  field: EvalFieldKey;
  total: number;
  correct: number; // reference non-null & predicted matches
  incorrect: number; // reference non-null & predicted non-null mismatch
  correctEmpty: number; // reference null & predicted null
  missedEmpty: number; // reference non-null & predicted null
  hallucinatedNonNull: number; // reference null & predicted non-null
  accuracy: number; // (correct + correctEmpty) / total
  nonEmptyRecall: number | null; // correct / (correct + incorrect + missedEmpty)
  correctEmptyRate: number | null; // correctEmpty / (correctEmpty + hallucinatedNonNull)
}

export interface EvalSummaryReport {
  totalDocuments: number;
  totalFields: number;
  overallAccuracy: number;
  correctEmptyRate: number | null;
  referenceFixRate: number | null;
  hallucinationCount: number;
  perField: FieldAccuracyStats[];
  byLanguage: Record<
    "th" | "en",
    {
      documents: number;
      overallAccuracy: number;
      correctEmptyRate: number | null;
    }
  >;
  byDocumentType: Record<
    string,
    {
      documents: number;
      overallAccuracy: number;
      correctEmptyRate: number | null;
    }
  >;
}

export interface FixRateDecisionRow {
  editedFields: readonly string[];
  totalFieldsReviewed: number;
}

export interface UserFixRateStats {
  decisionsCount: number;
  totalFieldsReviewed: number;
  editedFieldsCount: number;
  fixRate: number | null; // editedFieldsCount / totalFieldsReviewed
  byField: Record<string, number>;
}

function normalizeString(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function valuesMatch(field: EvalFieldKey, expected: unknown, predicted: unknown): boolean {
  if (expected === null && predicted === null) return true;
  if (expected === null || predicted === null) return false;
  if (field === "name") {
    return (
      typeof expected === "string" &&
      typeof predicted === "string" &&
      normalizeString(expected) === normalizeString(predicted)
    );
  }
  return expected === predicted;
}

export function extractionToEvalAnswer(
  extraction: ValidatedExtraction,
): EvalReferenceAnswer {
  return {
    name: extraction.name,
    amountInMinorUnits: extraction.amountInMinorUnits,
    currency: extraction.currency,
    cycle: extraction.cycle,
    dueDate: extraction.dueDate,
    paidDate: extraction.paidDate,
    trialEndDate: extraction.trialEndDate,
    documentType: extraction.documentType,
  };
}

function roundRate(num: number, den: number): number | null {
  if (den === 0) return null;
  return Math.round((num / den) * 10000) / 10000;
}

function summarizeSubset(cases: readonly EvalCaseResult[]): {
  documents: number;
  overallAccuracy: number;
  correctEmptyRate: number | null;
} {
  let total = 0;
  let exact = 0;
  let emptyTotal = 0;
  let emptyCorrect = 0;

  for (const item of cases) {
    for (const field of EVAL_FIELD_KEYS) {
      total += 1;
      const exp = item.expected[field];
      const pred = item.predicted[field];
      if (exp === null) {
        emptyTotal += 1;
        if (pred === null) {
          emptyCorrect += 1;
          exact += 1;
        }
      } else if (valuesMatch(field, exp, pred)) {
        exact += 1;
      }
    }
  }

  return {
    documents: cases.length,
    overallAccuracy: total ? Math.round((exact / total) * 10000) / 10000 : 0,
    correctEmptyRate: roundRate(emptyCorrect, emptyTotal),
  };
}

export function evaluateReceiptPredictions(
  cases: readonly EvalCaseResult[],
): EvalSummaryReport {
  const perField: FieldAccuracyStats[] = EVAL_FIELD_KEYS.map((field) => {
    let correct = 0;
    let incorrect = 0;
    let correctEmpty = 0;
    let missedEmpty = 0;
    let hallucinatedNonNull = 0;

    for (const item of cases) {
      const exp = item.expected[field];
      const pred = item.predicted[field];
      if (exp === null) {
        if (pred === null) correctEmpty += 1;
        else hallucinatedNonNull += 1;
      } else if (pred === null) {
        missedEmpty += 1;
      } else if (valuesMatch(field, exp, pred)) {
        correct += 1;
      } else {
        incorrect += 1;
      }
    }

    const total = cases.length;
    const nonEmptyTotal = correct + incorrect + missedEmpty;
    const emptyTotal = correctEmpty + hallucinatedNonNull;

    return {
      field,
      total,
      correct,
      incorrect,
      correctEmpty,
      missedEmpty,
      hallucinatedNonNull,
      accuracy: total ? Math.round(((correct + correctEmpty) / total) * 10000) / 10000 : 0,
      nonEmptyRecall: roundRate(correct, nonEmptyTotal),
      correctEmptyRate: roundRate(correctEmpty, emptyTotal),
    };
  });

  const totalFields = cases.length * EVAL_FIELD_KEYS.length;
  const totalExact = perField.reduce((sum, f) => sum + f.correct + f.correctEmpty, 0);
  const totalEmpty = perField.reduce(
    (sum, f) => sum + f.correctEmpty + f.hallucinatedNonNull,
    0,
  );
  const totalCorrectEmpty = perField.reduce((sum, f) => sum + f.correctEmpty, 0);
  const hallucinationCount = perField.reduce((sum, f) => sum + f.hallucinatedNonNull, 0);
  const reviewableFields = perField.filter((field) => field.field !== "documentType");
  const fieldsToFix = reviewableFields.reduce(
    (sum, field) => sum + field.incorrect + field.missedEmpty + field.hallucinatedNonNull,
    0,
  );

  const thCases = cases.filter((c) => c.language === "th");
  const enCases = cases.filter((c) => c.language === "en");

  const docTypes = Array.from(new Set(cases.map((c) => c.documentType)));
  const byDocumentType: EvalSummaryReport["byDocumentType"] = {};
  for (const type of docTypes) {
    byDocumentType[type] = summarizeSubset(cases.filter((c) => c.documentType === type));
  }

  return {
    totalDocuments: cases.length,
    totalFields,
    overallAccuracy: totalFields
      ? Math.round((totalExact / totalFields) * 10000) / 10000
      : 0,
    correctEmptyRate: roundRate(totalCorrectEmpty, totalEmpty),
    referenceFixRate: roundRate(fieldsToFix, cases.length * reviewableFields.length),
    hallucinationCount,
    perField,
    byLanguage: {
      th: summarizeSubset(thCases),
      en: summarizeSubset(enCases),
    },
    byDocumentType,
  };
}

export function computeUserFixRate(
  decisions: readonly FixRateDecisionRow[],
): UserFixRateStats {
  let totalFieldsReviewed = 0;
  let editedFieldsCount = 0;
  const byField: Record<string, number> = {};

  for (const row of decisions) {
    totalFieldsReviewed += row.totalFieldsReviewed;
    editedFieldsCount += row.editedFields.length;
    for (const field of row.editedFields) {
      byField[field] = (byField[field] ?? 0) + 1;
    }
  }

  return {
    decisionsCount: decisions.length,
    totalFieldsReviewed,
    editedFieldsCount,
    fixRate: roundRate(editedFieldsCount, totalFieldsReviewed),
    byField,
  };
}
