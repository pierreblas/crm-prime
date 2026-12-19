"use client";

import Link from "next/link";
import type { BotAttends, BotTargetKind, BotTargets } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { ChannelMark } from "@/features/inbox/ChannelMark";
import { CHANNEL_KINDS, KIND_LABEL, attendsText, joinEs, targetHint, toggleTarget } from "./attends";

/**
 * La pestaña «Dónde contesta» del agente: todos los sitios juntos (números de
 * WhatsApp, Messenger, Instagram, TikTok y embudos), con quién contesta hoy en
 * cada uno y las reglas en el orden en que se aplican.
 *
 * Marcar un sitio que tiene otro agente se lo quita (un sitio, un solo
 * agente): la fila lo dice antes de guardar.
 */
export function WhereAnswers({
  botId,
  isActive,
  isPrincipal,
  makeDefault,
  principalName,
  attends,
  targets,
  onAttends,
  onMakeDefault,
}: {
  /** null: agente nuevo. */
  botId: string | null;
  isActive: boolean;
  /** Ya es el principal (guardado). */
  isPrincipal: boolean;
  /** Pasa a ser el principal al guardar. */
  makeDefault: boolean;
  /** El principal de la empresa hoy. */
  principalName: string | null;
  attends: BotAttends;
  targets: BotTargets;
  onAttends: (next: BotAttends) => void;
  onMakeDefault: (v: boolean) => void;
}) {
  const principal = isPrincipal || makeDefault;
  const connected = CHANNEL_KINDS.filter((k) => targets[k].length > 0);
  const missing = CHANNEL_KINDS.filter((k) => targets[k].length === 0);
  const now = attendsText({ attends, targets, principal });

  const group = (kind: BotTargetKind) => (
    <div className="agent-where__group" key={kind} data-where-kind={kind}>
      {/* Los embudos van en su propia tarjeta, que ya lleva el título. */}
      {kind !== "pipelines" && (
        <div className="agent-where__kind">
          <ChannelMark kind={kind} size={14} />
          {KIND_LABEL[kind]}
        </div>
      )}
      <ul className="agent-where__rows">
        {targets[kind].map((t) => {
          const checked = attends[kind].includes(t.id);
          const hint = targetHint({ kind, target: t, checked, botId, principal, principalName });
          return (
            <li key={t.id}>
              <label className={`agent-where__row${checked ? " is-on" : ""}`} data-where-target={t.id}>
                <input type="checkbox" checked={checked} onChange={(e) => onAttends(toggleTarget(attends, kind, t.id, e.target.checked))} />
                <span className="agent-where__name">{t.name}</span>
                <span className={`agent-where__state is-${hint.tone}`} data-where-state>
                  {hint.text}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <>
      <section className="agent-card" data-where>
        <header className="agent-card__head">
          <div>
            <h3>Dónde contesta</h3>
            <p>Elige si es el agente de todo lo que no tenga uno propio, o solo de lo que marques.</p>
          </div>
        </header>

        <div className="agent-where__modes" role="radiogroup" aria-label="Dónde contesta este agente">
          <label className={`agent-where__mode${principal ? " is-on" : ""}`} data-where-mode="principal">
            <input type="radio" name="where-mode" checked={principal} onChange={() => !isPrincipal && onMakeDefault(true)} />
            <strong>Agente principal</strong>
            <span>Contesta en todo lo que no tenga un agente propio: números, páginas y cuentas, también los que conectes después.</span>
          </label>
          <label className={`agent-where__mode${!principal ? " is-on" : ""}${isPrincipal ? " is-off" : ""}`} data-where-mode="chosen">
            <input type="radio" name="where-mode" checked={!principal} disabled={isPrincipal} onChange={() => onMakeDefault(false)} />
            <strong>Solo donde yo elija</strong>
            <span>Contesta únicamente en lo que marques abajo.</span>
          </label>
        </div>
        {isPrincipal ? (
          <span className="agent-hint" data-where-note="principal">
            Siempre hay un agente principal. Para que deje de serlo este, elige «Agente principal» en otro agente.
          </span>
        ) : makeDefault ? (
          <span className="agent-hint" data-where-note="becomes-principal">
            Al guardar pasa a ser el principal{principalName ? <> en lugar de «{principalName}», que se queda solo con lo que tenga marcado</> : null}.
          </span>
        ) : null}

        {connected.length > 0 ? (
          <div className="agent-where__groups">{connected.map(group)}</div>
        ) : (
          <div className="agent-callout is-warn" data-where-empty>
            <NavIcon name="alert" size={16} />
            <span>
              Todavía no hay ningún canal conectado. Conecta tu WhatsApp y vuelve aquí para elegir dónde contesta.{" "}
              <Link href="/settings?tab=channels">Ir a Canales</Link>
            </span>
          </div>
        )}
        {connected.length > 0 && missing.length > 0 && (
          <span className="agent-hint" data-where-missing>
            Sin conectar todavía: {joinEs(missing.map((k) => KIND_LABEL[k]))}. <Link href="/settings?tab=channels">Ir a Canales</Link>
          </span>
        )}
      </section>

      {targets.pipelines.length > 0 && (
        <section className="agent-card">
          <header className="agent-card__head">
            <div>
              <h3>Embudos</h3>
              <p>
                Mandan sobre el canal: si el cliente tiene una oportunidad abierta en un embudo marcado, contesta este agente, escriba por donde
                escriba.
              </p>
            </div>
          </header>
          <div className="agent-where__groups">{group("pipelines")}</div>
        </section>
      )}

      <section className="agent-card agent-where__rules">
        <header className="agent-card__head">
          <div>
            <h3>Cómo se decide quién contesta</h3>
          </div>
        </header>
        <ol>
          <li>
            Si el cliente tiene una <strong>oportunidad abierta en un embudo con agente</strong>, contesta ese agente.
          </li>
          <li>
            Si no, el agente del <strong>canal por el que escribe</strong>: el número, la página o la cuenta.
          </li>
          <li>
            Si ese canal no tiene agente, el <strong>agente principal</strong>.
          </li>
        </ol>
        <span className="agent-hint">Un agente pausado no contesta: se pasa a la regla siguiente.</span>
        <p className={`agent-where__now${now.none ? " is-none" : ""}`} data-where-summary>
          {!isActive ? "Está pausado: no contesta. Al activarlo, contestará en: " : "Con esto contesta en: "}
          <strong>{now.none ? "ningún sitio (solo en «Probar conversación»)" : lower(now.text)}</strong>.
        </p>
      </section>
    </>
  );
}

/** «Todo lo que…» → «todo lo que…» dentro de una frase; los nombres propios no se tocan. */
function lower(text: string): string {
  return text.startsWith("Todo ") ? `t${text.slice(1)}` : text;
}
