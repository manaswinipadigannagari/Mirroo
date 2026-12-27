import mongoose from "mongoose";
import "../models/User.js";
import { env, validateStartupEnvironment } from "./env.js";

export async function connectDatabase(): Promise<void> {
  validateStartupEnvironment();
  if (!env.mongoUri) {
    throw new Error("MONGODB_URI is required; cannot start without database persistence.");
  }

  await mongoose.connect(env.mongoUri, { serverSelectionTimeoutMS: 5000 });
  console.info("Connected to MongoDB.");
}
