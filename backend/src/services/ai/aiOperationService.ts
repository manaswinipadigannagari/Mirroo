import type {
  AiJobOperation,
  AiSummaryResult,
} from "../../types/ai.js";
import { validateAiResult } from "./aiOutputSchema.js";
import { generateStructuredAiResult } from "./aiProvider.js";

type AiResult =
  | ReturnType<typeof validateAiResult>;

const summaryBatchSize = 200;

export async function generateValidatedAiResult(
  operation: AiJobOperation,
  input: Record<string, unknown>,
  signal: AbortSignal,
  reportProgress: (progress: number) => Promise<void> = async () => undefined,
): Promise<AiResult> {
  const objects = input.objects;
  if (operation !== "summary" || !Array.isArray(objects) || objects.length <= summaryBatchSize) {
    const raw = await generateStructuredAiResult(operation, input, signal);
    return validateAiResult(operation, raw, input);
  }

  const summaries: AiSummaryResult[] = [];
  const batches = Math.ceil(objects.length / summaryBatchSize);
  for (let index = 0; index < batches; index += 1) {
    const batch = objects.slice(index * summaryBatchSize, (index + 1) * summaryBatchSize);
    const raw = await generateStructuredAiResult(operation, { objects: batch }, signal);
    const result = validateAiResult("summary", raw, {});
    if (!("summary" in result)) throw new Error("The AI summary validation returned an unexpected result.");
    summaries.push(result);
    await reportProgress(25 + Math.floor(((index + 1) / batches) * 50));
  }
  const raw = await generateStructuredAiResult(operation, { summaries }, signal);
  return validateAiResult("summary", raw, {});
}
