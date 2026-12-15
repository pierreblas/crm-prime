import type { QueryClient } from "@tanstack/react-query";
import { describeContactDeletion } from "@crm/shared";
import { confirmDialog } from "@/lib/confirm";
import { deleteContacts, previewContactDeletion } from "@/lib/bff";

/**
 * Antes de eliminar se dice lo que se va con ellos (chats, oportunidades,
 * citas, correos), contado en el servidor con su mismo alcance. Devuelve
 * cuántos se eliminaron, o null si se canceló.
 */
export async function confirmAndDeleteContacts(ids: string[]): Promise<number | null> {
  const impact = await previewContactDeletion(ids);
  if (!impact.contacts) throw new Error(ids.length === 1 ? "Ese contacto ya no está o no lo puedes ver." : "Esos contactos ya no están o no los puedes ver.");
  const ok = await confirmDialog({
    title: impact.contacts === 1 ? "Eliminar contacto" : `Eliminar ${impact.contacts.toLocaleString("es")} contactos`,
    message: describeContactDeletion(impact),
    confirmLabel: "Eliminar",
    danger: true,
  });
  if (!ok) return null;
  return (await deleteContacts(ids)).deleted;
}

/** Contactos, chats, tablero y agenda se piden de nuevo: ya no están. */
export function refreshAfterContactDeletion(queryClient: QueryClient): void {
  for (const key of ["contact-directory", "conversations", "unread-count", "pipeline", "bookings"]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}
