import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from "@nestjs/common";
import type {
  ImportUrlInput,
  ImportUrlResult,
  IngestKnowledgeInput,
  KnowledgeDocDto,
  KnowledgeHit,
  KnowledgeIndexStatus,
} from "@crm/shared";
import { Prisma } from "@prisma/client";
import { fetchPublicPage, htmlToText, sameSiteLinks, UnsafeUrlError } from "./url-import";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from "./embeddings/embedding.provider";
import { SQL_FOLD_FROM, SQL_FOLD_TO, fuseHits, searchTerms, tsQuery, type Candidate } from "./knowledge-search";

const CHUNK_SIZE = 600;
// Cuántos fragmentos trae cada una de las dos búsquedas antes de juntarlas.
const CANDIDATES = 8;
const HEAL_EVERY_MS = 30 * 60_000;

/** Lo que vale la pena pasarle al agente: comparte palabras exactas o se parece lo suficiente. */
export function isRelevant(h: Pick<KnowledgeHit, "score" | "exact">): boolean {
  return !!h.exact || h.score > 0.15;
}

@Injectable()
export class KnowledgeService implements OnModuleInit {
  private readonly logger = new Logger("Knowledge");
  // Cuándo se revisó por última vez, por empresa, si hay documentos por reindexar.
  private readonly healedAt = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    @Inject(EMBEDDING_PROVIDER) private readonly embedder: EmbeddingProvider,
  ) {}

  // El índice vectorial lo crea la migración 20261107160000_knowledge_hnsw_index
  // (Prisma no lo expresa en el schema). La aplicación entra sin privilegios de
  // dueño, así que aquí no se crea nada: solo se comprueba y se avisa.
  async onModuleInit(): Promise<void> {
    try {
      const rows = await this.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_indexes
         WHERE tablename = 'knowledge_chunks' AND indexname = 'knowledge_chunks_embedding_hnsw'`;
      if (!rows[0]?.n) {
        this.logger.warn("Falta el índice HNSW de knowledge_chunks: faltan migraciones por aplicar.");
      }
    } catch (e) {
      this.logger.warn(`No se pudo comprobar el índice HNSW: ${(e as Error).message}`);
    }
  }

  // ── Ingesta: trocear + embeber + almacenar ──────────────────
  async ingest(input: IngestKnowledgeInput): Promise<KnowledgeDocDto> {
    const doc = await this.prisma.knowledgeDoc.create({
      data: {
        orgId: this.tenant.orgId(),
        title: input.title,
        source: input.source ?? null,
        content: input.content,
      },
    });

    const chunks = this.chunk(input.content);
    // Con qué se indexa: si luego cambia el proveedor, se reindexa solo. Se
    // pregunta antes de embeber (el nombre del enrutador es compartido entre
    // empresas y podría ser el de otra).
    const embedder = await this.currentEmbedder();
    const vectors = await this.embedder.embed(chunks);
    await this.prisma.knowledgeDoc.update({
      where: { id: doc.id },
      data: { metadata: { embedder } as Prisma.InputJsonValue },
    });

    for (let i = 0; i < chunks.length; i++) {
      const created = await this.prisma.knowledgeChunk.create({
        data: {
          docId: doc.id,
          content: chunks[i]!,
          tokenCount: Math.ceil(chunks[i]!.length / 4),
        },
      });
      await this.prisma.$executeRawUnsafe(
        `UPDATE knowledge_chunks SET embedding = '${this.toVector(vectors[i]!)}'::vector WHERE id = $1`,
        created.id,
      );
    }

    this.logger.log(`Ingesta "${doc.title}": ${chunks.length} chunks`);
    return { id: doc.id, title: doc.title, source: doc.source, chunks: chunks.length, createdAt: doc.createdAt.toISOString() };
  }

  // ── Búsqueda: por significado y por palabras exactas ───────
  /**
   * Junta dos búsquedas (ver knowledge-search.ts). Si la de significado no
   * está disponible (sin IA, o falla el proveedor), queda la de palabras: el
   * agente nunca se queda buscando con vectores de mentira.
   *
   * El filtro por empresa va explícito aunque RLS también lo imponga. Son dos
   * defensas distintas: RLS solo actúa si la aplicación se conecta con el rol
   * restringido, y estas consultas tienen que ser correctas también sin él. Sin
   * esto, el agente de una empresa citaría los documentos internos de otra en
   * una respuesta a un cliente.
   */
  async search(query: string, topK = 4): Promise<KnowledgeHit[]> {
    if (!query.trim()) return [];
    const orgId = this.tenant.orgId();
    const embedder = await this.currentEmbedder();
    this.healSoon(orgId, embedder);
    const [vector, words] = await Promise.all([
      embedder === "fake"
        ? Promise.resolve([] as Candidate[])
        : this.byMeaning(query, embedder, orgId).catch((e: Error) => {
            this.logger.warn(`Búsqueda por significado no disponible (${embedder}): ${e.message}`);
            return [] as Candidate[];
          }),
      this.byWords(query, orgId),
    ]);
    return fuseHits(vector, words, topK);
  }

  /** Devuelve fragmentos relevantes (texto) para inyectar en el contexto del agente. */
  async retrieve(query: string, topK = 3): Promise<string[]> {
    const hits = await this.search(query, topK);
    // Filtra ruido: lo que comparte palabras exactas, o se parece lo suficiente.
    return hits.filter(isRelevant).map((h) => h.content);
  }

  private async byMeaning(query: string, embedder: string, orgId: string): Promise<Candidate[]> {
    const [vec] = await this.embedder.embed([query]);
    const lit = this.toVector(vec!);
    // Solo los documentos indexados con el mismo proveedor: los vectores de
    // proveedores distintos no se pueden comparar (los demás se reindexan solos).
    const rows = await this.prisma.$queryRawUnsafe<{ id: string; content: string; docTitle: string; score: number }[]>(
      `SELECT kc.id, kc.content, kd.title AS "docTitle",
              1 - (kc.embedding <=> '${lit}'::vector) AS score
       FROM knowledge_chunks kc
       JOIN knowledge_docs kd ON kd.id = kc."docId"
       WHERE kc.embedding IS NOT NULL
         AND kd."isActive" = true
         AND kd."orgId" = $1
         AND kd.metadata->>'embedder' = $2
       ORDER BY kc.embedding <=> '${lit}'::vector
       LIMIT ${CANDIDATES}`,
      orgId,
      embedder,
    );
    return rows.map((r) => ({ id: r.id, content: r.content, docTitle: r.docTitle, score: Number(r.score) }));
  }

  /**
   * Los fragmentos con las palabras de la pregunta: primero los que tienen
   * todas; si no hay, los que tienen alguna. Sin tildes ni mayúsculas, con
   * las palabras reducidas a su raíz en español (envío ↔ envíos) y cortando
   * por cualquier símbolo, como searchTerms: sin eso, «SKU-4471» se guardaba
   * como «-4471» y buscar «4471» no lo encontraba.
   */
  private async byWords(query: string, orgId: string): Promise<Candidate[]> {
    const terms = searchTerms(query);
    for (const mode of terms.length > 1 ? (["all", "any"] as const) : (["any"] as const)) {
      const q = tsQuery(terms, mode);
      if (!q) return [];
      const rows = await this.prisma.$queryRawUnsafe<{ id: string; content: string; docTitle: string }[]>(
        `SELECT kc.id, kc.content, kd.title AS "docTitle"
         FROM knowledge_chunks kc
         JOIN knowledge_docs kd ON kd.id = kc."docId",
              to_tsquery('spanish', $2) q,
              to_tsvector('spanish', regexp_replace(translate(lower(kc.content), $3, $4), '[^a-z0-9]+', ' ', 'g')) v
         WHERE kd."isActive" = true
           AND kd."orgId" = $1
           AND v @@ q
         ORDER BY ts_rank_cd(v, q) DESC
         LIMIT ${CANDIDATES}`,
        orgId,
        q,
        SQL_FOLD_FROM,
        SQL_FOLD_TO,
      );
      if (rows.length) return rows.map((r) => ({ ...r, score: null }));
    }
    return [];
  }

  // ── Estado del índice y reindexado ──────────────────────────
  /**
   * Cuántos documentos hay y si se puede buscar por significado. Si alguno
   * quedó indexado con otro proveedor (cambió la clave o el proveedor), se
   * reindexa aquí mismo: nadie tiene que pulsar nada.
   */
  async indexStatus(): Promise<KnowledgeIndexStatus> {
    const embedder = await this.currentEmbedder();
    let stale = (await this.staleDocs(embedder)).length;
    if (stale > 0 && embedder !== "fake") {
      try {
        await this.reindex({ onlyStale: true });
        stale = 0;
      } catch (e) {
        this.logger.warn(`No se pudo reindexar solo: ${(e as Error).message}`);
      }
    }
    const docs = await this.prisma.knowledgeDoc.count({ where: { orgId: this.tenant.orgId() } });
    return { embedder, docs, stale };
  }

  /**
   * Los documentos indexados con otro proveedor no salen en la búsqueda por
   * significado. Si nadie abre la pantalla del conocimiento, se reindexan aquí,
   * en segundo plano y como mucho cada media hora por empresa.
   */
  private healSoon(orgId: string, embedder: string): void {
    if (embedder === "fake") return;
    const last = this.healedAt.get(orgId) ?? 0;
    if (Date.now() - last < HEAL_EVERY_MS) return;
    this.healedAt.set(orgId, Date.now());
    void this.reindex({ onlyStale: true }).catch((e: Error) => this.logger.warn(`No se pudo reindexar solo: ${e.message}`));
  }

  private async currentEmbedder(): Promise<string> {
    return (await this.embedder.current?.()) ?? this.embedder.name;
  }

  private async staleDocs(embedder: string): Promise<{ id: string }[]> {
    const docs = await this.prisma.knowledgeDoc.findMany({
      where: { orgId: this.tenant.orgId() },
      select: { id: true, metadata: true },
    });
    return docs.filter((d) => (d.metadata as { embedder?: string } | null)?.embedder !== embedder);
  }

  /**
   * Vuelve a calcular los vectores de todos los documentos con el proveedor
   * actual. Hace falta al cambiar de proveedor: los vectores de uno no se
   * pueden comparar con los de otro.
   */
  async reindex(opts: { onlyStale?: boolean } = {}): Promise<{ docs: number; chunks: number }> {
    const embedder = await this.currentEmbedder();
    const only = opts.onlyStale ? (await this.staleDocs(embedder)).map((d) => d.id) : null;
    const docs = await this.prisma.knowledgeDoc.findMany({
      where: { orgId: this.tenant.orgId(), ...(only ? { id: { in: only } } : {}) },
      select: { id: true, metadata: true, chunks: { select: { id: true, content: true } } },
    });
    let total = 0;
    for (const doc of docs) {
      if (!doc.chunks.length) continue;
      const vectors = await this.embedder.embed(doc.chunks.map((c) => c.content));
      for (let i = 0; i < doc.chunks.length; i++) {
        await this.prisma.$executeRawUnsafe(
          `UPDATE knowledge_chunks SET embedding = '${this.toVector(vectors[i]!)}'::vector WHERE id = $1`,
          doc.chunks[i]!.id,
        );
      }
      total += doc.chunks.length;
      await this.prisma.knowledgeDoc.update({
        where: { id: doc.id },
        data: {
          metadata: {
            ...((doc.metadata as Record<string, unknown> | null) ?? {}),
            embedder,
          } as Prisma.InputJsonValue,
        },
      });
    }
    if (docs.length) this.logger.log(`Reindexado: ${docs.length} documentos, ${total} fragmentos con ${embedder}`);
    return { docs: docs.length, chunks: total };
  }

  // ── Importar desde una web ──────────────────────────────────
  /**
   * Descarga la página (y, si se pide, las del mismo sitio que enlaza, hasta
   * 15) y guarda cada una como documento. Volver a importar la misma URL
   * sustituye el documento anterior en vez de duplicarlo. `maxPages` acota
   * el rastreo (el asistente de bienvenida lee menos para no hacer esperar).
   */
  async importUrl(input: ImportUrlInput, maxPages = 15): Promise<ImportUrlResult> {
    const MAX_PAGES = input.crawl ? maxPages : 1;
    const result: ImportUrlResult = { imported: [], skipped: [] };
    const queue = [input.url];
    const seen = new Set<string>();

    while (queue.length && result.imported.length + result.skipped.length < MAX_PAGES) {
      const url = queue.shift()!;
      if (seen.has(url)) continue;
      seen.add(url);
      try {
        const page = await fetchPublicPage(url);
        seen.add(page.url);
        const { title, text } = htmlToText(page.html);
        if (input.crawl && result.imported.length + result.skipped.length === 0) {
          for (const l of sameSiteLinks(page.html, page.url)) if (!seen.has(l)) queue.push(l);
        }
        if (text.length < 200) {
          result.skipped.push({ url: page.url, reason: "Casi no tiene texto" });
          continue;
        }
        const old = await this.prisma.knowledgeDoc.findMany({ where: { source: page.url }, select: { id: true } });
        if (old.length) await this.prisma.knowledgeDoc.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
        const doc = await this.ingest({
          title: (title || new URL(page.url).pathname || page.url).slice(0, 200),
          content: text.slice(0, 200_000),
          source: page.url,
        });
        result.imported.push({ title: doc.title, url: page.url, chunks: doc.chunks });
      } catch (e) {
        if (e instanceof UnsafeUrlError && result.imported.length + result.skipped.length === 0) {
          throw new BadRequestException(e.message);
        }
        result.skipped.push({ url, reason: (e as Error).message.slice(0, 160) });
      }
    }
    if (!result.imported.length && result.skipped.length === 1 && !input.crawl) {
      throw new BadRequestException(`No se pudo importar: ${result.skipped[0]!.reason}`);
    }
    return result;
  }

  // ── CRUD de documentos ──────────────────────────────────────
  async listDocs(): Promise<KnowledgeDocDto[]> {
    const docs = await this.prisma.knowledgeDoc.findMany({
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { chunks: true } } },
    });
    return docs.map((d) => ({
      id: d.id,
      title: d.title,
      source: d.source,
      chunks: d._count.chunks,
      createdAt: d.createdAt.toISOString(),
    }));
  }

  async deleteDoc(id: string): Promise<void> {
    const doc = await this.prisma.knowledgeDoc.findUnique({ where: { id } });
    if (!doc) throw new NotFoundException("Documento no encontrado");
    await this.prisma.knowledgeDoc.delete({ where: { id } });
  }

  // ── Helpers ─────────────────────────────────────────────────
  private toVector(arr: number[]): string {
    return `[${arr.map((x) => x.toFixed(6)).join(",")}]`;
  }

  private chunk(text: string, size = CHUNK_SIZE): string[] {
    const paras = text
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    const chunks: string[] = [];
    let cur = "";
    for (const p of paras) {
      if (cur && (cur + "\n\n" + p).length > size) {
        chunks.push(cur);
        cur = p;
      } else {
        cur = cur ? cur + "\n\n" + p : p;
      }
    }
    if (cur) chunks.push(cur);
    // Partir párrafos muy largos.
    return chunks.flatMap((c) =>
      c.length > size * 2 ? this.hardSplit(c, size) : [c],
    );
  }

  private hardSplit(text: string, size: number): string[] {
    const out: string[] = [];
    for (let i = 0; i < text.length; i += size) {
      out.push(text.slice(i, i + size));
    }
    return out;
  }
}
