#!/usr/bin/env bash
# Copia de los datos de UNA empresa, para entregársela a su administrador
# cuando la pide (Términos §8 y Privacidad §12).
#
# Solo lee: cada sesión abre la base en modo de solo lectura, así que no puede
# cambiar nada aunque el script tuviera un error. Nunca saca tokens ni claves.
#
# En el servidor, desde la carpeta del proyecto:
#
#   bash scripts/respaldo-empresa.sh buscar <parte del nombre>
#   bash scripts/respaldo-empresa.sh sacar <empresa> [zona horaria]
#
# «buscar» enseña las empresas que coinciden, con su administrador y cuántos
# datos tienen. «sacar» deja una carpeta `respaldo-<empresa>-<fecha>` y, si se
# puede, un `.zip` al lado. <empresa> es el código de la columna «empresa».
#
# La zona horaria (America/Lima, America/Argentina/Buenos_Aires…) es la de las
# horas de los archivos. Sin indicarla se usa la de la agenda de la empresa y,
# si no tiene, UTC.
#
# No incluye los archivos adjuntos (fotos, audios, documentos): en
# conversaciones.csv se indica qué mensajes tienen uno y si sigue guardado.
#
# Para probarlo fuera del servidor:
#   RESPALDO_PSQL='docker exec -i crm-db psql -U crm -d mi_base' bash scripts/respaldo-empresa.sh …

set -euo pipefail

ENV_FILE="${ENV_FILE:-.env.production}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"

# psql dentro del contenedor de la base. El SQL entra siempre por la entrada
# estándar: así las variables (:'empresa') las escapa psql y no la terminal.
sql() {
  if [ -n "${RESPALDO_PSQL:-}" ]; then
    # shellcheck disable=SC2086
    $RESPALDO_PSQL -X -q -v ON_ERROR_STOP=1 "$@"
  else
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T db \
      sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -q -v ON_ERROR_STOP=1 "$@"' psql "$@"
  fi
}

# Lo primero de cada sesión: solo lectura, y ver todas las empresas aunque la
# base tenga activado el aislamiento por empresa (la consulta filtra después).
INICIO="set default_transaction_read_only = on; set app.current_org = '*';"

uso() {
  sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

buscar() {
  local texto="${1:-}"
  [ -n "$texto" ] || uso
  { echo "$INICIO"; cat <<'SQL'; } | sql -v texto="$texto" -P pager=off
select o.slug as empresa, o.name as nombre, o.plan,
  coalesce((select string_agg(u.email, ', ' order by u.email) from users u
            where u."orgId" = o.id and u.role = 'ADMIN' and u."isActive"), '') as administradores,
  (select count(*) from contacts c where c."orgId" = o.id) as contactos,
  (select count(*) from conversations c where c."orgId" = o.id) as conversaciones,
  (select count(*) from messages m where m."orgId" = o.id) as mensajes,
  (select count(*) from deals d where d."orgId" = o.id) as oportunidades
from organizations o
where o.name ilike '%' || :'texto' || '%' or o.slug ilike '%' || :'texto' || '%'
order by o.name;
SQL
}

# Un archivo CSV que Excel abre con tildes (marca UTF-8 al principio).
csv() {
  local archivo="$1"
  printf '\xEF\xBB\xBF' > "$archivo"
  { echo "$INICIO"; cat; } | sql -v empresa="$EMPRESA" -v zona="$ZONA" >> "$archivo"
}

# Un valor suelto (una línea).
valor() {
  { echo "$INICIO"; cat; } | sql -At -v empresa="$EMPRESA" -v zona="$ZONA"
}

sacar() {
  EMPRESA="${1:-}"
  [ -n "$EMPRESA" ] || uso
  local zona_pedida="${2:-}"
  ZONA="UTC"

  local hay
  hay="$(valor <<'SQL'
select count(*) from organizations where slug = :'empresa';
SQL
)"
  if [ "$hay" != "1" ]; then
    echo "No hay ninguna empresa con el código «$EMPRESA». Búscala antes:" >&2
    echo "  bash scripts/respaldo-empresa.sh buscar <parte del nombre>" >&2
    exit 1
  fi

  ZONA="$zona_pedida"
  if [ -z "$ZONA" ]; then
    ZONA="UTC"
    ZONA="$(valor <<'SQL'
select coalesce((select b.timezone from booking_settings b
                 join organizations o on o.id = b."orgId" where o.slug = :'empresa'), 'UTC');
SQL
)"
  fi
  local zona_ok
  zona_ok="$(valor <<'SQL'
select count(*) from pg_timezone_names where name = :'zona';
SQL
)"
  if [ "$zona_ok" != "1" ]; then
    echo "No conozco la zona horaria «$ZONA». Ejemplos: America/Lima, America/Argentina/Buenos_Aires, UTC." >&2
    exit 1
  fi

  local dia carpeta
  dia="$(date +%Y-%m-%d)"
  carpeta="respaldo-$EMPRESA-$dia"
  if [ -e "$carpeta" ]; then
    echo "Ya existe la carpeta $carpeta. Bórrala o muévela y vuelve a probar." >&2
    exit 1
  fi
  mkdir "$carpeta"
  chmod 700 "$carpeta"

  echo "Sacando los datos de «$EMPRESA» (horas en $ZONA)…"

  # Texto libre que Excel podría tomar por una fórmula: se le antepone un apóstrofo.
  # (El teléfono no lleva: empieza por + y debe seguir siendo un teléfono.)

  csv "$carpeta/contactos.csv" <<'SQL'
copy (
  select
    c.phone as telefono_o_id,
    case when c.name ~ '^[=@+-]' then '''' || c.name else coalesce(c.name, '') end as nombre,
    coalesce((select string_agg(t.name, ', ' order by t.name)
              from contact_tags ct join tags t on t.id = ct."tagId"
              where ct."contactId" = c.id), '') as etiquetas,
    coalesce(s.name, '') as fuente,
    case when c."optIn" then 'sí' else 'no' end as acepta_mensajes,
    to_char(c."createdAt" at time zone 'UTC' at time zone :'zona', 'YYYY-MM-DD HH24:MI') as creado,
    coalesce(to_char(c."lastMessageAt" at time zone 'UTC' at time zone :'zona', 'YYYY-MM-DD HH24:MI'), '') as ultimo_mensaje,
    coalesce(c.metadata::text, '') as otros_datos
  from contacts c
  join organizations o on o.id = c."orgId"
  left join sources s on s.id = c."sourceId"
  where o.slug = :'empresa'
  order by c."createdAt", c.id
) to stdout with (format csv, header);
SQL

  csv "$carpeta/conversaciones.csv" <<'SQL'
copy (
  select
    cv.id as conversacion,
    to_char(m."createdAt" at time zone 'UTC' at time zone :'zona', 'YYYY-MM-DD HH24:MI:SS') as fecha_hora,
    case when c.name ~ '^[=@+-]' then '''' || c.name else coalesce(c.name, '') end as contacto,
    c.phone as telefono_o_id,
    cv."channelKind" as canal,
    coalesce(w."displayPhoneNumber", p.name, '') as numero_o_pagina,
    case m.direction when 'INBOUND' then 'recibido' else 'enviado' end as sentido,
    case m.author when 'CONTACT' then 'cliente' when 'AI' then 'agente de IA' else 'persona del equipo' end as escrito_por,
    lower(m.type::text) as tipo,
    case when m.content ~ '^[=@+-]' then '''' || m.content else coalesce(m.content, '') end as texto,
    case when m."mediaPurgedAt" is not null then 'borrado por antigüedad'
         when m."mediaUrl" is not null then 'sí' else '' end as adjunto,
    coalesce(nullif(m.transcript, ''), '') as lo_que_decia_el_adjunto,
    coalesce(m.note, '') as detalle,
    case when m.direction = 'INBOUND' then ''
         else case m.status when 'QUEUED' then 'en cola' when 'SENT' then 'enviado'
                            when 'DELIVERED' then 'entregado' when 'READ' then 'leído'
                            else 'no se envió' end end as estado
  from messages m
  join conversations cv on cv.id = m."conversationId"
  join contacts c on c.id = cv."contactId"
  join organizations o on o.id = m."orgId"
  left join whatsapp_connections w on w.id = cv."channelId"
  left join meta_pages p on p.id = cv."metaPageId"
  where o.slug = :'empresa'
  order by cv."createdAt", cv.id, m."createdAt", m.id
) to stdout with (format csv, header);
SQL

  csv "$carpeta/notas.csv" <<'SQL'
copy (
  select
    to_char(n."createdAt" at time zone 'UTC' at time zone :'zona', 'YYYY-MM-DD HH24:MI') as fecha_hora,
    n."conversationId" as conversacion,
    case when c.name ~ '^[=@+-]' then '''' || c.name else coalesce(c.name, '') end as contacto,
    c.phone as telefono_o_id,
    coalesce(u.name, u.email, '') as escrita_por,
    case when n.body ~ '^[=@+-]' then '''' || n.body else n.body end as nota
  from notes n
  join conversations cv on cv.id = n."conversationId"
  join contacts c on c.id = cv."contactId"
  join organizations o on o.id = cv."orgId"
  left join users u on u.id = n."authorId"
  where o.slug = :'empresa'
  order by n."createdAt", n.id
) to stdout with (format csv, header);
SQL

  csv "$carpeta/oportunidades.csv" <<'SQL'
copy (
  select
    d.id as oportunidad,
    case when d.title ~ '^[=@+-]' then '''' || d.title else d.title end as titulo,
    case when c.name ~ '^[=@+-]' then '''' || c.name else coalesce(c.name, '') end as contacto,
    c.phone as telefono_o_id,
    pl.name as embudo,
    st.name as etapa,
    case when d."discardedAt" is not null then 'descartada'
         when st."isWon" then 'ganada' when st."isLost" then 'perdida' else 'abierta' end as situacion,
    coalesce(d.value::text, '') as valor,
    d.currency as moneda,
    coalesce(u.name, u.email, '') as responsable,
    to_char(d."createdAt" at time zone 'UTC' at time zone :'zona', 'YYYY-MM-DD HH24:MI') as creada,
    coalesce(to_char(d."closedAt" at time zone 'UTC' at time zone :'zona', 'YYYY-MM-DD HH24:MI'), '') as cerrada,
    coalesce(d."lostReason", '') as motivo_de_perdida,
    coalesce(d.fields::text, '') as campos
  from deals d
  join organizations o on o.id = d."orgId"
  join contacts c on c.id = d."contactId"
  join pipeline_stages st on st.id = d."stageId"
  join pipelines pl on pl.id = st."pipelineId"
  left join users u on u.id = d."ownerId"
  where o.slug = :'empresa'
  order by d."createdAt", d.id
) to stdout with (format csv, header);
SQL

  csv "$carpeta/oportunidades-historial.csv" <<'SQL'
copy (
  select
    e."dealId" as oportunidad,
    case when d.title ~ '^[=@+-]' then '''' || d.title else d.title end as titulo,
    to_char(e."createdAt" at time zone 'UTC' at time zone :'zona', 'YYYY-MM-DD HH24:MI:SS') as fecha_hora,
    case e.kind when 'created' then 'se creó' when 'stage' then 'cambió de etapa'
                when 'owner' then 'cambió de responsable' when 'discarded' then 'se descartó'
                when 'restored' then 'se recuperó' when 'lost_reason' then 'motivo de pérdida'
                when 'value' then 'cambió el valor' else e.kind end as que_paso,
    coalesce(sf.name, '') as de_etapa,
    coalesce(st.name, '') as a_etapa,
    case when e.actor like 'user:%' then coalesce(u.name, u.email, 'una persona del equipo')
         when e.actor = 'ai' then 'agente de IA'
         when e.actor like 'flow:%' then 'una automatización'
         when e.actor like 'api:%' then 'la API'
         when e.actor like 'system:%' then 'Driony (automático)'
         else coalesce(e.actor, '') end as quien,
    coalesce(e.meta::text, '') as detalle
  from deal_events e
  join deals d on d.id = e."dealId"
  join organizations o on o.id = e."orgId"
  left join pipeline_stages sf on sf.id = e."fromStageId"
  left join pipeline_stages st on st.id = e."toStageId"
  left join users u on e.actor like 'user:%' and u.id = substr(e.actor, 6)
  where o.slug = :'empresa'
  order by e."createdAt", e.id
) to stdout with (format csv, header);
SQL

  csv "$carpeta/documentos.csv" <<'SQL'
copy (
  select
    case when k.title ~ '^[=@+-]' then '''' || k.title else k.title end as titulo,
    coalesce(k.source, '') as origen,
    case when k."isActive" then 'sí' else 'no' end as en_uso,
    to_char(k."createdAt" at time zone 'UTC' at time zone :'zona', 'YYYY-MM-DD HH24:MI') as creado,
    case when k.content ~ '^[=@+-]' then '''' || k.content else k.content end as contenido
  from knowledge_docs k
  join organizations o on o.id = k."orgId"
  where o.slug = :'empresa'
  order by k."createdAt", k.id
) to stdout with (format csv, header);
SQL

  # El LÉEME: qué es cada archivo, cuántas filas trae y los identificadores de
  # WhatsApp (van aquí, en texto, porque Excel redondea los números tan largos).
  valor > "$carpeta/LEEME.txt" <<'SQL'
select concat_ws(E'\n',
  'Copia de los datos de ' || o.name || ' en Driony',
  'Fecha de corte: ' || to_char(now() at time zone :'zona', 'YYYY-MM-DD HH24:MI') || ' (' || :'zona' || ')',
  'Todas las horas de los archivos están en esa zona horaria.',
  '',
  'Archivos (se abren con Excel, Google Sheets o cualquier editor de texto):',
  '  contactos.csv                 ' || (select count(*) from contacts x where x."orgId" = o.id) || ' contactos, con sus etiquetas',
  '  conversaciones.csv            ' || (select count(*) from messages x where x."orgId" = o.id) || ' mensajes de '
                                       || (select count(*) from conversations x where x."orgId" = o.id) || ' conversaciones, uno por fila y en orden',
  '  notas.csv                     ' || (select count(*) from notes x join conversations y on y.id = x."conversationId" where y."orgId" = o.id) || ' notas internas de los chats',
  '  oportunidades.csv             ' || (select count(*) from deals x where x."orgId" = o.id) || ' oportunidades, con su etapa actual',
  '  oportunidades-historial.csv   ' || (select count(*) from deal_events x where x."orgId" = o.id) || ' cambios registrados en esas oportunidades',
  '  documentos.csv                ' || (select count(*) from knowledge_docs x where x."orgId" = o.id) || ' documentos de conocimiento (su texto)',
  '',
  'La columna «conversacion» (y «oportunidad») es el mismo código en todos los',
  'archivos: sirve para juntar los mensajes, las notas y el historial de cada una.',
  '',
  'Archivos adjuntos (fotos, audios, documentos): no van en esta copia. En',
  'conversaciones.csv la columna «adjunto» dice qué mensajes tenían uno.',
  '  Siguen guardados: ' || (select count(*) from messages x where x."orgId" = o.id and x."mediaUrl" is not null and x."mediaPurgedAt" is null),
  '  Borrados por antigüedad: ' || (select count(*) from messages x where x."orgId" = o.id and x."mediaPurgedAt" is not null),
  '',
  'Números de WhatsApp conectados:',
  coalesce((select string_agg(
      '  ' || coalesce(w."displayPhoneNumber", '(sin número visible)')
      || E'\n    Identificador del número: ' || w."phoneNumberId"
      || E'\n    Identificador de la cuenta de WhatsApp Business: ' || coalesce(w."wabaId", '(no registrado)')
      || E'\n    Conexión: ' || case w.mode when 'coexistence' then 'coexistencia (sigue funcionando la app del celular)' else 'solo API' end
      || case when w."isActive" then '' else ' · desconectado' end,
      E'\n' order by w."connectedAt")
    from whatsapp_connections w where w."orgId" = o.id), '  (ninguno)'),
  '',
  'Esta copia no contiene contraseñas, tokens ni claves de acceso.'
)
from organizations o where o.slug = :'empresa';
SQL

  chmod 600 "$carpeta"/*

  echo
  cat "$carpeta/LEEME.txt"
  echo

  if command -v zip >/dev/null 2>&1; then
    zip -q -r "$carpeta.zip" "$carpeta"
    chmod 600 "$carpeta.zip"
    echo "Listo: $(pwd)/$carpeta.zip"
  else
    tar -czf "$carpeta.tar.gz" "$carpeta"
    chmod 600 "$carpeta.tar.gz"
    echo "Listo: $(pwd)/$carpeta.tar.gz   (este servidor no tiene «zip»)"
  fi
  echo "Cuando lo hayas entregado, borra del servidor la carpeta y el archivo."
}

case "${1:-}" in
  buscar) shift; buscar "$@" ;;
  sacar) shift; sacar "$@" ;;
  *) uso ;;
esac
