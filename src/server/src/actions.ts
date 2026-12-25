// Actions for 影音格式转换台. Conversion itself happens in the browser
// (Web Audio / MediaRecorder / canvas); the server only keeps the archive:
// converted outputs the user chose to save, stored as blobs with a
// catalogue row each.

import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

// ~25 MB of file bytes once base64-decoded.
const MAX_BASE64 = 36_000_000;

const recordShape = z.object({
  id: z.number(),
  title: z.string(),
  sourceName: z.string(),
  sourceFormat: z.string(),
  sourceSize: z.number(),
  kind: z.enum(["audio", "video", "image"]),
  targetFormat: z.string(),
  outputSize: z.number(),
  durationSec: z.number().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  settings: z.string(),
  mime: z.string(),
  url: z.string(),
  createdAt: z.string(),
});

export const Actions = {
  listRecords: defineAction({
    description: "Lists archived conversion outputs, newest first, with download URLs and archive totals.",
    request: z.object({ limit: z.number().int().positive().max(500).default(200) }),
    response: z.object({
      records: z.array(recordShape),
      totalCount: z.number(),
      totalBytes: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.records)
        .orderBy(desc(schema.records.id))
        .limit(args.limit);
      const records = await Promise.all(
        rows.map(async (row) => ({
          id: row.id,
          title: row.title,
          sourceName: row.sourceName,
          sourceFormat: row.sourceFormat,
          sourceSize: row.sourceSize,
          kind: row.kind,
          targetFormat: row.targetFormat,
          outputSize: row.outputSize,
          durationSec: row.durationSec,
          width: row.width,
          height: row.height,
          settings: row.settings,
          mime: row.mime,
          url: await ctx.blobs.getUrl(row.blobKey),
          createdAt: row.createdAt.toISOString(),
        })),
      );
      return {
        records,
        totalCount: rows.length,
        totalBytes: rows.reduce((sum, r) => sum + r.outputSize, 0),
      };
    },
  }),

  saveRecord: defineAction({
    description: "Saves one converted output file into the archive (max about 25 MB) with its conversion details.",
    request: z.object({
      title: z.string().trim().min(1).max(200),
      sourceName: z.string().min(1).max(300),
      sourceFormat: z.string().min(1).max(20),
      sourceSize: z.number().int().nonnegative(),
      kind: z.enum(["audio", "video", "image"]),
      targetFormat: z.string().min(1).max(20),
      durationSec: z.number().nonnegative().nullable(),
      width: z.number().int().positive().nullable(),
      height: z.number().int().positive().nullable(),
      settings: z.string().max(500),
      mime: z.string().min(1).max(100),
      dataBase64: z.string().min(1).max(MAX_BASE64),
    }),
    response: z.object({ id: z.number(), outputSize: z.number() }),
    async handler(ctx, args) {
      const binary = atob(args.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const ext = args.targetFormat.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
      const key = `archive/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mime });
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.records)
        .values({
          title: args.title,
          sourceName: args.sourceName,
          sourceFormat: args.sourceFormat,
          sourceSize: args.sourceSize,
          kind: args.kind,
          targetFormat: args.targetFormat,
          outputSize: bytes.length,
          durationSec: args.durationSec,
          width: args.width,
          height: args.height,
          settings: args.settings,
          blobKey: key,
          mime: args.mime,
        })
        .returning();
      if (!inserted) throw new Error("存档失败，请重试");
      ctx.invalidateQueries();
      return { id: inserted.id, outputSize: bytes.length };
    },
  }),

  renameRecord: defineAction({
    description: "Renames one archived output.",
    request: z.object({ id: z.number().int().positive(), title: z.string().trim().min(1).max(200) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.update(schema.records).set({ title: args.title }).where(eq(schema.records.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteRecord: defineAction({
    description: "Deletes one archived output and its stored file.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.records).where(eq(schema.records.id, args.id));
      const row = rows[0];
      if (row) {
        await ctx.blobs.delete(row.blobKey).catch(() => undefined);
        await db.delete(schema.records).where(eq(schema.records.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
