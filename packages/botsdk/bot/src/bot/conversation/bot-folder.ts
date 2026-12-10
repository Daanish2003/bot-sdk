import { posix } from "node:path";
import { sql } from "drizzle-orm";

import type { Transaction } from "../../plugin";

/** The directory the user's Bots share on their Computer. */
export const sharedDirectory = "/home/user/shared";

/** A Bot's own directory on its user's Computer, where its relative paths and commands start. */
export function botDirectory(botId: string): string {
  return `/home/user/bots/${botId}`;
}

/** Serializes background writes and cleanup. Acquire before taking a Conversation lock. */
export async function lockBotFiles(tx: Transaction, botId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`memory-pass:${botId}`}, 0))`,
  );
}

/**
 * Resolves a tool's path, or a `shell` call's cwd: relative to the Bot's directory, or absolute
 * anywhere. With none, it is the Bot's directory itself.
 */
export function resolvePath(botId: string, path: string | undefined): string {
  return posix.resolve(botDirectory(botId), path ?? ".");
}
