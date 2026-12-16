import { namedTemplateVars } from "@crm/shared";
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  type CreateTemplateInput,
  type SyncTemplatesResult,
  type TemplateButton,
  type TemplateCard,
  type TemplateCategory,
  type TemplateDto,
  type TemplateHeader,
  type TemplateStatusValue,
  type TemplateVariable,
  type UpdateTemplateInput,
  carouselButtonTypes,
  isMediaHeader,
  templateIdFromFlowToken,
  templateProblem,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import {
  STORAGE_PROVIDER,
  parseStorageRef,
  toStorageRef,
  type StorageProvider,
} from "../../infra/storage/storage.provider";
import { downloadFileLink, fileKind } from "../products/file-link";
import {
  MetaTemplateClient,
  countVariables,
  normalizeStatus,
  type MetaTemplate,
  type MetaTemplateComponent,
  type TemplateDefinition,
} from "./meta-template.client";
import { i18n } from "../../i18n/i18n";
import { MetaFlowClient } from "./meta-flow.client";
import { buildFlowJson, formAnswersNote } from "./wa-form";

type MediaFormat = "IMAGE" | "VIDEO" | "DOCUMENT";
const MEDIA_WANTED: Record<MediaFormat, string> = {
  IMAGE: "una imagen JPG o PNG",
  VIDEO: "un video MP4",
  DOCUMENT: "un documento (PDF, Word o Excel)",
};

@Injectable()
export class TemplateService {
  private readonly logger = new Logger("Templates");

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly meta: MetaTemplateClient,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    // Publica en Meta los formularios de los botones «Abrir formulario».
    @Inject(MetaFlowClient) private readonly flows?: MetaFlowClient,
  ) {}

  async list(): Promise<TemplateDto[]> {
    const rows = await this.prisma.template.findMany({
      orderBy: { createdAt: "desc" },
    });
    return rows.map((t) => this.toDto(t));
  }

  async create(input: CreateTemplateInput): Promise<TemplateDto> {
    const problem = templateProblem(input);
    if (problem) throw new BadRequestException(problem);
    this.assertVariablesMatch(input.body, input.variables);

    const duplicate = await this.prisma.template.findFirst({
      where: { name: input.name, language: input.language },
    });
    if (duplicate) {
      throw new BadRequestException(
        i18n("template.duplicate", { name: input.name, language: input.language }),
      );
    }

    const cards = input.cards ?? null;
    let buttons = input.buttons;
    let waTemplateId: string | null = null;
    let status: TemplateStatusValue = "PENDING";
    if (input.submitToMeta) {
      const sent = await this.sendToMeta({ ...input, buttons, cards });
      waTemplateId = sent.waTemplateId;
      status = sent.status;
      buttons = sent.buttons;
    }

    const row = await this.prisma.template.create({
      data: {
        orgId: this.tenant.orgId(),
        waTemplateId,
        name: input.name,
        language: input.language,
        category: input.category,
        status,
        header: (input.header ?? undefined) as unknown as Prisma.InputJsonValue,
        body: input.body,
        footer: input.footer,
        buttons: buttons as unknown as Prisma.InputJsonValue,
        ...(cards ? { cards: cards as unknown as Prisma.InputJsonValue } : {}),
        variables: input.variables as unknown as Prisma.InputJsonValue,
        syncedAt: waTemplateId ? new Date() : null,
      },
    });
    return this.toDto(row);
  }

  /**
   * Manda a Meta un borrador (una plantilla que se guardó sin enviar), con las
   * mismas comprobaciones que al crearla. Si Meta no la recibe, queda como estaba.
   */
  async submit(id: string): Promise<TemplateDto> {
    const existing = await this.prisma.template.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Plantilla no encontrada");
    if (existing.waTemplateId) throw new BadRequestException("Esta plantilla ya está en Meta.");
    const t = this.toDto(existing);
    const problem = templateProblem(t);
    if (problem) throw new BadRequestException(problem);
    this.assertVariablesMatch(t.body, t.variables);

    const sent = await this.sendToMeta(t);
    const row = await this.prisma.template.update({
      where: { id },
      data: {
        waTemplateId: sent.waTemplateId,
        status: sent.status,
        buttons: sent.buttons as unknown as Prisma.InputJsonValue,
        syncedAt: new Date(),
      },
    });
    return this.toDto(row);
  }

  /**
   * Sube los archivos de ejemplo, publica los formularios y crea la plantilla en
   * Meta. Devuelve su id, el estado que dio Meta y los botones con el id de cada
   * formulario puesto.
   */
  private async sendToMeta(def: Omit<TemplateDefinition, "buttons" | "cards"> & { buttons: TemplateButton[]; cards: TemplateCard[] | null }) {
    const cards = def.cards ?? null;
    // Antes de subir nada: que no falte el archivo de ninguna tarjeta.
    (cards ?? []).forEach((card, i) => this.assertCardFile(card, i));
    const handle = await this.headerExampleHandle(def.header);
    const cardHandles: string[] = [];
    for (const [i, card] of (cards ?? []).entries()) cardHandles.push(await this.cardExampleHandle(card, i));
    // El formulario se publica antes: la plantilla lleva su id en el botón.
    const buttons = await this.publishForms(def.name, def.buttons);
    const definition: TemplateDefinition = {
      name: def.name,
      language: def.language,
      category: def.category,
      header: def.header,
      body: def.body,
      footer: def.footer,
      buttons,
      cards,
      variables: def.variables,
    };
    const created = await this.meta.create(definition, handle, cardHandles);
    return { waTemplateId: created.id, status: created.status, buttons };
  }

  async update(id: string, input: UpdateTemplateInput): Promise<TemplateDto> {
    const existing = await this.prisma.template.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Plantilla no encontrada");
    if (existing.waTemplateId) return this.relabelVariables(existing, input);
    if (existing.readOnly) {
      throw new BadRequestException(
        "Esta plantilla se importó de Meta y usa componentes que el editor no cubre. Edítala en el panel de Meta.",
      );
    }
    if (input.body) {
      this.assertVariablesMatch(
        input.body,
        input.variables ?? (existing.variables as TemplateVariable[] | null) ?? [],
      );
    }
    const before = (existing.buttons as TemplateButton[] | null) ?? [];
    const merged = {
      category: (input.category ?? existing.category) as TemplateCategory,
      header: input.header !== undefined ? input.header : ((existing.header as TemplateHeader | null) ?? null),
      footer: input.footer !== undefined ? input.footer : existing.footer,
      buttons: input.buttons ?? before,
      cards: input.cards !== undefined ? input.cards : ((existing.cards as TemplateCard[] | null) ?? null),
    };
    const problem = templateProblem(merged, { allowAuthentication: true });
    if (problem) throw new BadRequestException(problem);

    const row = await this.prisma.template.update({
      where: { id },
      data: {
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.footer !== undefined ? { footer: input.footer } : {}),
        ...(input.header !== undefined
          ? { header: (input.header ?? undefined) as unknown as Prisma.InputJsonValue }
          : {}),
        ...(input.buttons !== undefined
          ? { buttons: merged.buttons as unknown as Prisma.InputJsonValue }
          : {}),
        ...(input.cards !== undefined
          ? { cards: input.cards ? (input.cards as unknown as Prisma.InputJsonValue) : Prisma.DbNull }
          : {}),
        ...(input.variables !== undefined
          ? { variables: input.variables as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });
    return this.toDto(row);
  }

  /**
   * Una plantilla que ya está en Meta no se edita: cambiarla aquí solo cambiaba
   * la copia de Driony, mientras Meta seguía mandando lo que aprobó (y el chat
   * mostraba otra cosa). Para cambiarla se duplica. Lo único que se puede tocar
   * es qué va en cada variable, que es de Driony y lo ve el equipo al enviarla.
   */
  private async relabelVariables(
    existing: { id: string; variables: Prisma.JsonValue },
    input: UpdateTemplateInput,
  ): Promise<TemplateDto> {
    const locked = new BadRequestException("Esta plantilla ya está en Meta y no se puede cambiar. Duplícala para hacer una nueva.");
    const other = (Object.keys(input) as (keyof UpdateTemplateInput)[]).filter((k) => k !== "variables" && input[k] !== undefined);
    if (other.length > 0 || !input.variables) throw locked;
    const current = (existing.variables as TemplateVariable[] | null) ?? [];
    const labels = new Map(input.variables.map((v) => [v.index, v.label]));
    if (labels.size !== current.length || current.some((v) => !labels.has(v.index))) throw locked;
    const variables = current.map((v) => ({ ...v, label: labels.get(v.index)! }));
    const row = await this.prisma.template.update({
      where: { id: existing.id },
      data: { variables: variables as unknown as Prisma.InputJsonValue },
    });
    return this.toDto(row);
  }

  async remove(id: string): Promise<{ ok: true }> {
    const t = await this.prisma.template.findUnique({
      where: { id },
      include: { _count: { select: { campaigns: true } } },
    });
    if (!t) throw new NotFoundException("Plantilla no encontrada");
    if (t._count.campaigns > 0) {
      throw new BadRequestException(
        "La plantilla se usa en una difusión. Elimina antes esa difusión.",
      );
    }
    if (t.waTemplateId) {
      await this.meta.remove(t.name, t.waTemplateId);
    }
    await this.prisma.template.delete({ where: { id } });
    return { ok: true };
  }

  /**
   * El archivo que sale en el encabezado si el envío no elige otro: flujos,
   * seguimientos, citas y la bienvenida de formularios. No cambia nada en Meta,
   * así que vale también para las aprobadas y las que vinieron de allí.
   */
  async setHeaderMedia(id: string, mediaUrl: string): Promise<TemplateDto> {
    const t = await this.prisma.template.findUnique({ where: { id } });
    if (!t) throw new NotFoundException("Plantilla no encontrada");
    const header = (t.header as TemplateHeader | null) ?? null;
    if (!isMediaHeader(header)) throw new BadRequestException("Esta plantilla no lleva archivo en el encabezado.");
    const storageId = parseStorageRef(mediaUrl);
    if (!storageId) throw new BadRequestException("Sube el archivo del encabezado.");
    const file = await this.storage.read(storageId);
    if (!file) throw new BadRequestException("El archivo ya no está: vuelve a subirlo.");
    if (fileKind(file.mimeType) !== header.format) {
      throw new BadRequestException(`El encabezado de esta plantilla pide ${MEDIA_WANTED[header.format]}.`);
    }
    const row = await this.prisma.template.update({
      where: { id },
      data: { header: { format: header.format, example: toStorageRef(storageId) } as unknown as Prisma.InputJsonValue },
    });
    return this.toDto(row);
  }

  /** Cuándo se intentó traer el archivo de cada plantilla: si falla, no se insiste en cada destinatario de una difusión. */
  private readonly recoverTried = new Map<string, number>();

  /**
   * El encabezado de una plantilla, con su archivo: si está aprobada en Meta y
   * Driony no lo tiene guardado, lo trae (el de muestra con el que se aprobó) y
   * lo guarda. Nunca lanza: sin archivo, quien envía dice qué hacer.
   */
  async recoverHeader(id: string): Promise<TemplateHeader | null> {
    const t = await this.prisma.template.findUnique({ where: { id }, select: { id: true, name: true, waTemplateId: true, header: true } });
    const header = (t?.header as TemplateHeader | null | undefined) ?? null;
    if (!t || !isMediaHeader(header) || header.example || !t.waTemplateId) return header;
    if (Date.now() - (this.recoverTried.get(id) ?? 0) < 10 * 60_000) return header;
    this.recoverTried.set(id, Date.now());
    try {
      const parsed = parseMetaTemplate(await this.meta.get(t.waTemplateId));
      if (parsed.header?.format !== header.format) return header;
      const saved = await this.headerToSave(parsed.header, parsed.headerSample, null, t.name);
      if (!isMediaHeader(saved) || !saved.example) return header;
      await this.prisma.template.update({ where: { id }, data: { header: saved as unknown as Prisma.InputJsonValue } });
      return saved;
    } catch (e) {
      this.logger.warn(`Plantilla ${t.name}: no se pudo traer de Meta el archivo de su encabezado (${(e as Error).message})`);
      return header;
    }
  }

  /**
   * Las tarjetas de un carrusel, con su archivo: las que Driony no tiene
   * guardadas se traen de Meta (las de muestra con las que se aprobó). Nunca lanza.
   */
  async recoverCards(id: string): Promise<TemplateCard[] | null> {
    const t = await this.prisma.template.findUnique({ where: { id }, select: { id: true, name: true, waTemplateId: true, cards: true } });
    const cards = (t?.cards as TemplateCard[] | null | undefined) ?? null;
    if (!t || !cards || cards.every((c) => c.header.example) || !t.waTemplateId) return cards;
    const key = `cards:${id}`;
    if (Date.now() - (this.recoverTried.get(key) ?? 0) < 10 * 60_000) return cards;
    this.recoverTried.set(key, Date.now());
    try {
      const parsed = parseMetaTemplate(await this.meta.get(t.waTemplateId));
      if (!parsed.cards || parsed.cards.length !== cards.length) return cards;
      const saved = await this.cardsToSave(parsed.cards, parsed.cardSamples, cards, t.name);
      if (!saved || saved.every((c, i) => c.header.example === cards[i]?.header.example)) return cards;
      await this.prisma.template.update({ where: { id }, data: { cards: saved as unknown as Prisma.InputJsonValue } });
      return saved;
    } catch (e) {
      this.logger.warn(`Plantilla ${t.name}: no se pudieron traer de Meta los archivos de sus tarjetas (${(e as Error).message})`);
      return cards;
    }
  }

  /**
   * La nota del chat de un formulario de Driony respondido: cada respuesta con
   * su pregunta. null si el formulario no es de una plantilla de esta empresa.
   */
  async formAnswers(responseJson: string): Promise<string | null> {
    let token: unknown;
    try {
      token = (JSON.parse(responseJson) as { flow_token?: unknown } | null)?.flow_token;
    } catch {
      return null;
    }
    const id = templateIdFromFlowToken(token);
    if (!id) return null;
    const t = await this.prisma.template.findUnique({ where: { id }, select: { buttons: true } }).catch(() => null);
    const button = ((t?.buttons as TemplateButton[] | null | undefined) ?? []).find((b) => b.type === "FLOW");
    return button?.type === "FLOW" && button.form ? formAnswersNote(responseJson, button.form) : null;
  }

  /** Para la pantalla: la plantilla con su archivo, traído de Meta si hacía falta. */
  async withHeaderMedia(id: string): Promise<TemplateDto> {
    await this.recoverHeader(id);
    await this.recoverCards(id);
    const t = await this.prisma.template.findUnique({ where: { id } });
    if (!t) throw new NotFoundException("Plantilla no encontrada");
    return this.toDto(t);
  }

  /** Aparte para poder sustituirlo en las pruebas: sale a internet. */
  private fetchSample(url: string): Promise<{ buffer: Buffer; mimeType: string }> {
    return downloadFileLink(url);
  }

  /**
   * El encabezado que se guarda al sincronizar. Se conserva el archivo que ya
   * tenía (antes se perdía); si no tiene, se baja el de muestra con el que Meta
   * la aprobó, que es el que todos los envíos esperan. Que no se pueda bajar no
   * corta la sincronización.
   */
  private async headerToSave(header: TemplateHeader | null, sample: string | null, previous: unknown, name: string): Promise<TemplateHeader | null> {
    if (!isMediaHeader(header)) return header;
    const before = previous as TemplateHeader | null | undefined;
    if (isMediaHeader(before) && before.format === header.format && before.example) return { ...header, example: before.example };
    const example = await this.sampleToStorage(header.format, sample, name, "su encabezado");
    return example ? { ...header, example } : header;
  }

  /** Igual que el encabezado, para cada tarjeta de un carrusel. */
  private async cardsToSave(cards: TemplateCard[] | null, samples: (string | null)[], previous: unknown, name: string): Promise<TemplateCard[] | null> {
    if (!cards) return null;
    const before = Array.isArray(previous) ? (previous as TemplateCard[]) : [];
    const out: TemplateCard[] = [];
    for (const [i, card] of cards.entries()) {
      const old = before[i];
      if (old?.header?.format === card.header.format && old.header.example) {
        out.push({ ...card, header: { ...card.header, example: old.header.example } });
        continue;
      }
      const example = await this.sampleToStorage(card.header.format, samples[i] ?? null, `${name}-tarjeta-${i + 1}`, `la tarjeta ${i + 1}`);
      out.push(example ? { ...card, header: { ...card.header, example } } : card);
    }
    return out;
  }

  /** Baja el archivo de muestra con el que Meta aprobó la plantilla y lo guarda. Que falle no corta nada. */
  private async sampleToStorage(format: MediaFormat, sample: string | null, name: string, what: string): Promise<string | undefined> {
    if (!sample) return undefined;
    try {
      const file = await this.fetchSample(sample);
      if (fileKind(file.mimeType) !== format) throw new Error(`es ${file.mimeType}`);
      const ext = { "image/jpeg": "jpg", "image/png": "png", "video/mp4": "mp4", "application/pdf": "pdf" }[file.mimeType] ?? "bin";
      const stored = await this.storage.save(file.buffer, file.mimeType, `${name}.${ext}`);
      return toStorageRef(stored.id);
    } catch (e) {
      this.logger.warn(`Plantilla ${name}: no se pudo guardar el archivo de ${what} (${(e as Error).message})`);
      return undefined;
    }
  }

  /** Trae de Meta las plantillas de la cuenta y las refleja en el CRM. */
  async importFromMeta(): Promise<SyncTemplatesResult> {
    const remote = await this.meta.list();
    let imported = 0;
    let updated = 0;

    for (const t of remote) {
      const parsed = parseMetaTemplate(t);
      const existing = await this.prisma.template.findFirst({
        where: { OR: [{ waTemplateId: t.id }, { name: t.name, language: t.language }] },
      });
      const header = await this.headerToSave(parsed.header, parsed.headerSample, existing?.header, t.name);
      const cards = await this.cardsToSave(parsed.cards, parsed.cardSamples, existing?.cards, t.name);
      const data = {
        waTemplateId: t.id,
        name: t.name,
        language: t.language,
        category: (t.category?.toUpperCase() ?? "MARKETING") as TemplateCategory,
        status: normalizeStatus(t.status),
        header: (header ?? undefined) as unknown as Prisma.InputJsonValue,
        body: parsed.body,
        footer: parsed.footer,
        // Meta devuelve el botón de formulario solo con su id: se conserva el formulario armado en Driony.
        buttons: keepForms(parsed.buttons, existing?.buttons) as unknown as Prisma.InputJsonValue,
        cards: cards ? (cards as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        variables: parsed.variables as unknown as Prisma.InputJsonValue,
        rejectedReason: t.rejected_reason ?? null,
        readOnly: parsed.readOnly,
        syncedAt: new Date(),
      };
      if (existing) {
        await this.prisma.template.update({ where: { id: existing.id }, data });
        updated++;
      } else {
        await this.prisma.template.create({
          data: { ...data, orgId: this.tenant.orgId() },
        });
        imported++;
      }
    }

    this.logger.log(
      `Sincronización con Meta: ${imported} nuevas, ${updated} actualizadas`,
    );
    return { imported, updated, total: remote.length };
  }

  /**
   * Webhook `message_template_status_update`: Meta avisa cuando aprueba,
   * rechaza o pausa una plantilla.
   */
  async applyStatusUpdate(update: {
    waTemplateId?: string;
    name?: string;
    language?: string;
    status?: string;
    reason?: string | null;
    category?: string;
  }): Promise<void> {
    const where = update.waTemplateId
      ? { waTemplateId: update.waTemplateId }
      : update.name
        ? { name: update.name, language: update.language }
        : null;
    if (!where) return;

    const existing = await this.prisma.template.findFirst({ where });
    if (!existing) return;

    await this.prisma.template.update({
      where: { id: existing.id },
      data: {
        status: normalizeStatus(update.status),
        rejectedReason: update.reason ?? null,
        ...(update.category
          ? { category: update.category.toUpperCase() as TemplateCategory }
          : {}),
        syncedAt: new Date(),
      },
    });
    this.logger.log(
      `Plantilla ${existing.name} (${existing.language}) → ${normalizeStatus(update.status)}`,
    );
  }

  // ── Auxiliares ─────────────────────────────────────────────

  /** Sube a Meta el archivo de ejemplo del encabezado y devuelve su handle. */
  private async headerExampleHandle(
    header: TemplateHeader | null,
  ): Promise<string | undefined> {
    if (!header || header.format === "TEXT" || header.format === "LOCATION") {
      return undefined;
    }
    if (!header.example) {
      throw new BadRequestException(
        "Sube un archivo de ejemplo para el encabezado: Meta lo exige para aprobar la plantilla.",
      );
    }
    return this.uploadExample(header.example);
  }

  /** El archivo de una tarjeta del carrusel, subido a Meta para que revise la plantilla. */
  private async cardExampleHandle(card: TemplateCard, index: number): Promise<string> {
    this.assertCardFile(card, index);
    return this.uploadExample(card.header.example!, card.header.format, `La tarjeta ${index + 1}`);
  }

  private assertCardFile(card: TemplateCard, index: number): void {
    if (!card.header.example) {
      throw new BadRequestException(
        `Sube ${card.header.format === "VIDEO" ? "el video" : "la imagen"} de la tarjeta ${index + 1}: Meta lo exige para aprobar el carrusel.`,
      );
    }
  }

  private async uploadExample(ref: string, format?: MediaFormat, who = "El encabezado"): Promise<string> {
    const storageId = parseStorageRef(ref);
    if (!storageId) {
      throw new BadRequestException("El archivo de ejemplo no es válido.");
    }
    const file = await this.storage.read(storageId);
    if (!file) {
      throw new BadRequestException("El archivo de ejemplo ya no está disponible.");
    }
    if (format && fileKind(file.mimeType) !== format) {
      throw new BadRequestException(`${who} pide ${MEDIA_WANTED[format]}.`);
    }
    return this.meta.uploadHeaderExample(
      file.buffer,
      file.mimeType,
      `ejemplo-${storageId}`,
    );
  }

  /**
   * Publica en Meta el formulario de cada botón «Abrir formulario» que aún no
   * lo tiene y devuelve los botones con el id del formulario puesto.
   */
  private async publishForms(templateName: string, buttons: TemplateButton[]): Promise<TemplateButton[]> {
    const out: TemplateButton[] = [];
    for (const b of buttons) {
      if (b.type !== "FLOW" || b.flowId || !b.form) {
        out.push(b);
        continue;
      }
      if (!this.flows) throw new BadRequestException("Los formularios de WhatsApp no están disponibles en este servidor.");
      // Meta pide nombres únicos por cuenta: el de la plantilla y un sello de tiempo.
      const flowId = await this.flows.publish(`${templateName}_${Date.now().toString(36)}`.slice(0, 200), buildFlowJson(b.form));
      out.push({ ...b, flowId });
    }
    return out;
  }

  /** El cuerpo no puede tener huecos sin definir ni al revés. */
  private assertVariablesMatch(body: string, variables: TemplateVariable[]): void {
    const used = countVariables(body);
    const declared = variables.length;
    if (used !== declared) {
      throw new BadRequestException(
        i18n("template.variableMismatch", { used, declared }),
      );
    }
    const indexes = variables.map((v) => v.index).sort((a, b) => a - b);
    const consecutive = indexes.every((n, i) => n === i + 1);
    if (!consecutive) {
      throw new BadRequestException(
        "Las variables deben ir numeradas de forma consecutiva desde {{1}}.",
      );
    }
  }

  private toDto(t: {
    id: string;
    waTemplateId: string | null;
    name: string;
    language: string;
    category: string;
    status: string;
    header: unknown;
    body: string;
    footer: string | null;
    buttons: unknown;
    cards: unknown;
    variables: unknown;
    rejectedReason: string | null;
    readOnly: boolean;
    syncedAt: Date | null;
    createdAt: Date;
  }): TemplateDto {
    return {
      id: t.id,
      waTemplateId: t.waTemplateId,
      name: t.name,
      language: t.language,
      category: t.category as TemplateCategory,
      status: t.status as TemplateStatusValue,
      header: (t.header as TemplateHeader | null) ?? null,
      body: t.body,
      footer: t.footer,
      buttons: (t.buttons as TemplateButton[] | null) ?? [],
      cards: (t.cards as TemplateCard[] | null) ?? null,
      variables: variablesOf(t.body, t.variables),
      rejectedReason: t.rejectedReason,
      readOnly: t.readOnly,
      syncedAt: t.syncedAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
    };
  }
}

/**
 * Las variables guardadas o, si es una plantilla con variables con nombre
 * importada antes de que el CRM las entendiera (se guardó sin ninguna), las
 * que salen de su texto.
 */
function variablesOf(body: string, stored: unknown): TemplateVariable[] {
  const list = (stored as TemplateVariable[] | null) ?? [];
  if (list.length) return list;
  return namedTemplateVars(body).map((name, i) => ({ index: i + 1, label: name, name }));
}

/** Los botones que vienen de Meta, con el formulario de Driony que ya tenía cada uno. */
export function keepForms(buttons: TemplateButton[], previous: unknown): TemplateButton[] {
  const before = Array.isArray(previous) ? (previous as TemplateButton[]) : [];
  return buttons.map((b) => {
    if (b.type !== "FLOW" || b.form) return b;
    const same = before.find((p) => p.type === "FLOW" && p.flowId === b.flowId && p.form);
    return same?.type === "FLOW" ? { ...b, form: same.form } : b;
  });
}

/** El enlace de muestra de un archivo de ejemplo, tal como lo devuelve Meta al leer la plantilla. */
function sampleUrl(example: MetaTemplateComponent["example"]): string | null {
  const handle = typeof example === "object" ? (example as { header_handle?: unknown }).header_handle : null;
  const first = Array.isArray(handle) ? handle[0] : null;
  return typeof first === "string" && /^https:\/\//.test(first) ? first : null;
}

/** Convierte los componentes de Meta al modelo del CRM. */
export function parseMetaTemplate(t: MetaTemplate): {
  header: TemplateHeader | null;
  /** Enlace del archivo de muestra con el que Meta aprobó el encabezado. */
  headerSample: string | null;
  body: string;
  footer: string | null;
  buttons: TemplateButton[];
  /** Tarjetas del carrusel; null si no lo es. */
  cards: TemplateCard[] | null;
  /** Enlace de la muestra de cada tarjeta, en el mismo orden. */
  cardSamples: (string | null)[];
  variables: TemplateVariable[];
  readOnly: boolean;
} {
  let header: TemplateHeader | null = null;
  let headerSample: string | null = null;
  let body = "";
  let footer: string | null = null;
  const buttons: TemplateButton[] = [];
  let cards: TemplateCard[] | null = null;
  const cardSamples: (string | null)[] = [];
  // Catálogo, OTP, variables en las tarjetas…: Driony no sabe editarlas ni
  // enviarlas, se marcan de solo lectura.
  let readOnly = false;

  for (const c of t.components ?? []) {
    const type = c.type?.toUpperCase();
    if (type === "HEADER") {
      const format = (c.format ?? "TEXT").toUpperCase();
      if (format === "TEXT") header = { format: "TEXT", text: c.text ?? "" };
      else if (format === "LOCATION") header = { format: "LOCATION" };
      else if (format === "IMAGE" || format === "VIDEO" || format === "DOCUMENT") {
        header = { format };
        // Al leerla, Meta da un enlace; al crearla era un identificador («4::…»), que no sirve para bajarla.
        headerSample = sampleUrl(c.example);
      } else readOnly = true;
    } else if (type === "BODY") {
      body = c.text ?? "";
    } else if (type === "FOOTER") {
      footer = c.text ?? null;
    } else if (type === "BUTTONS") {
      for (const b of c.buttons ?? []) {
        const parsed = parseMetaButton(b);
        if (parsed) buttons.push(parsed);
        else readOnly = true;
      }
    } else if (type === "CAROUSEL") {
      const parsed = parseCarousel(c);
      cards = parsed.cards;
      cardSamples.push(...parsed.samples);
      if (parsed.readOnly) readOnly = true;
    } else if (type) {
      readOnly = true;
    }
  }

  // Creada en Meta con variables con nombre ({{nombre}}): se rellenan por
  // orden de aparición y se envían con su nombre.
  const named = namedTemplateVars(body);
  const variables = named.length
    ? named.map((name, i) => ({ index: i + 1, label: name, name }))
    : Array.from({ length: countVariables(body) }, (_, i) => ({
        index: i + 1,
        label: `Variable ${i + 1}`,
      }));

  return { header, headerSample, body, footer, buttons, cards, cardSamples, variables, readOnly };
}

/** Las tarjetas de un carrusel de Meta. Con variables en el texto o en el enlace, Driony no sabe enviarlas. */
function parseCarousel(c: MetaTemplateComponent): { cards: TemplateCard[] | null; samples: (string | null)[]; readOnly: boolean } {
  const cards: TemplateCard[] = [];
  const samples: (string | null)[] = [];
  let readOnly = false;
  for (const card of c.cards ?? []) {
    let format: "IMAGE" | "VIDEO" | null = null;
    let sample: string | null = null;
    let body: string | null = null;
    const buttons: TemplateButton[] = [];
    for (const part of card.components ?? []) {
      const type = part.type?.toUpperCase();
      if (type === "HEADER") {
        const f = (part.format ?? "").toUpperCase();
        if (f === "IMAGE" || f === "VIDEO") {
          format = f;
          sample = sampleUrl(part.example);
        } else readOnly = true;
      } else if (type === "BODY") {
        body = part.text ?? null;
        if (body?.includes("{{")) readOnly = true;
      } else if (type === "BUTTONS") {
        for (const b of part.buttons ?? []) {
          const parsed = parseMetaButton(b);
          const fits = parsed && (carouselButtonTypes as readonly string[]).includes(parsed.type) && !(parsed.type === "URL" && parsed.url.includes("{{"));
          if (parsed && fits) buttons.push(parsed);
          else readOnly = true;
        }
      } else if (type) {
        readOnly = true;
      }
    }
    if (!format) {
      readOnly = true;
      continue;
    }
    cards.push({ header: { format }, body, buttons });
    samples.push(sample);
  }
  if (!cards.length) readOnly = true;
  return { cards: cards.length ? cards : null, samples, readOnly };
}

function parseMetaButton(b: Record<string, unknown>): TemplateButton | null {
  const type = String(b.type ?? "").toUpperCase();
  const text = typeof b.text === "string" ? b.text : "";
  switch (type) {
    case "QUICK_REPLY":
      return { type: "QUICK_REPLY", text };
    case "URL":
      return typeof b.url === "string"
        ? { type: "URL", text, url: b.url }
        : null;
    case "PHONE_NUMBER":
      return typeof b.phone_number === "string"
        ? { type: "PHONE_NUMBER", text, phoneNumber: b.phone_number }
        : null;
    case "COPY_CODE":
      return { type: "COPY_CODE", example: String(b.example ?? "") };
    case "FLOW": {
      // Un formulario hecho en Meta: se envía con su id, sin verlo en Driony.
      const id = typeof b.flow_id === "string" || typeof b.flow_id === "number" ? String(b.flow_id) : "";
      return id ? { type: "FLOW", text, flowId: id, form: null } : null;
    }
    default:
      return null; // OTP, catálogo, productos…
  }
}

/** Solo para tests y depuración: expone el armado de componentes. */
export type { MetaTemplateComponent };
