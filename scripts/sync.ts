import * as dotenv from "dotenv";
import * as path from "path";
import { syncFromOfficialUpstream } from "../lib/sync";
import clientPromise from "../lib/mongo";

// Load .env.local first (Next.js convention), then fallback to .env
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  try {
    const result = await syncFromOfficialUpstream((msg) => {
      console.log(`[sync] ${msg}`);
    });
    console.log("[sync] Result:", JSON.stringify(result, null, 2));
  } finally {
    const client = await clientPromise().catch(() => null);
    if (client) {
      await client.close();
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[sync] Failed:", err);
    process.exit(1);
  });
