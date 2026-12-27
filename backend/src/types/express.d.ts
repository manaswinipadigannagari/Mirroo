import type { BoardAuth } from "./crdt.js";
import type { UserIdentity } from "./auth.js";

declare global {
  namespace Express {
    interface Request {
      boardAuth?: BoardAuth;
      accountUser?: UserIdentity;
    }
  }
}

export {};
