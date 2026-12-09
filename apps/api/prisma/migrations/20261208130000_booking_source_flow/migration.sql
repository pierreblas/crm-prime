-- Las citas que reserva el cliente desde un flujo (bloque «Agendar cita")
-- llevan su propio origen: «flow». La restricción solo admitía los de antes.
ALTER TABLE "bookings" DROP CONSTRAINT IF EXISTS "bookings_source_check";
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_source_check" CHECK ("source" IN ('ai','manual','api','link','flow'));
