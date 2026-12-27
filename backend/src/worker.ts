import mongoose from "mongoose";
import { connectDatabase } from "./config/database.js";
import { startAiJobWorker } from "./services/ai/aiJobWorker.js";
import { safeErrorSummary } from "./utils/safeError.js";

async function startWorker(): Promise<void> {
  await connectDatabase();
  const stop = startAiJobWorker();
  console.info("Mirro AI worker started.");

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      await stop();
      await mongoose.disconnect();
    })().catch((error: unknown) => {
      console.error("Unable to stop Mirro AI worker cleanly:", safeErrorSummary(error));
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

startWorker().catch((error: unknown) => {
  console.error("Unable to start Mirro AI worker:", safeErrorSummary(error));
  process.exitCode = 1;
});
