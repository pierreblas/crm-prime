import type { TemplateDto } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { STAGE_ICON, STAGE_TONE, stageLabel, templateStage } from "./templateFormat";

/** El estado de una plantilla: icono y palabra, con el color de su tono. */
export function StageChip({ template }: { template: Pick<TemplateDto, "status" | "waTemplateId"> }) {
  const stage = templateStage(template);
  return (
    <span className="tpl-stage" data-tone={STAGE_TONE[stage]} data-stage={stage}>
      <NavIcon name={STAGE_ICON[stage]} size={13} />
      {stageLabel(template)}
    </span>
  );
}
