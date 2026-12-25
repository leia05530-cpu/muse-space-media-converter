import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One archived conversion output. The file bytes live in blob storage under
// blob_key; this row is the catalogue entry the archive UI lists.
export const records = sqliteTable("records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  sourceName: text("source_name").notNull(),
  sourceFormat: text("source_format").notNull(),
  sourceSize: integer("source_size").notNull(),
  kind: text("kind", { enum: ["audio", "video", "image"] }).notNull(),
  targetFormat: text("target_format").notNull(),
  outputSize: integer("output_size").notNull(),
  durationSec: real("duration_sec"),
  width: integer("width"),
  height: integer("height"),
  settings: text("settings").notNull(),
  blobKey: text("blob_key").notNull(),
  mime: text("mime").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
