# Redes sociales: intención vigente de la fase 1

La fase 1 valida el camino privado y reversible para Dónde Aprendo AWS: dos
JPEG propios, cargados en orden desde la Mac, y un borrador de prueba por canal
en una organización Buffer Free. El resultado aceptable es exactamente un
borrador identificable en Instagram profesional, la página de LinkedIn y la
cuenta de X, con los dos medios en el orden enviado. Un borrador no es una
publicación ni una prueba de operación desatendida.

El cargador es reutilizable para entre 1 y 20 JPEG, pero esta fase usa
exactamente dos. La aceptación puede ejecutar una única tarea programada de
prueba para comprobar el contexto de la Mac. Eso no habilita la agenda
editorial recurrente.

Esta fase parte de las cuentas creadas por el titular y termina en la
comprobación de sus borradores. La operación de prueba se verifica directamente
con la autorización de la aceptación. La publicación periódica, las selecciones
en `/redes/` y la medición corresponden a fases posteriores.

## Identidades y credenciales

La conexión de Codex usa el MCP oficial de Buffer por OAuth. El operador puede
configurarlo una sola vez con:

```sh
codex mcp add buffer --url https://mcp.buffer.com/mcp
```

Se abre el navegador para iniciar sesión en Buffer y aprobar el acceso. Hay que
comprobar la cuenta mostrada antes de aprobarla. No se configura el MCP con la
API key de carga.

Antes de escribir, el operador debe comprobar mediante el MCP oficial de Buffer
la organización Free y los tres canales. Debe contrastar servicio, tipo, estado
conectado, ID de canal y el identificador nativo de cada perfil con la
configuración privada local. El nombre visible nunca basta. Si la cuenta,
organización, canal o autorización es desconocida, incorrecta o necesita
renovación, se detiene el procedimiento. Si el MCP no expone el ID nativo,
puede usarse la comprobación independiente del vínculo de cuenta documentada
para esta aceptación; sin esa evidencia, también se detiene.

La credencial para `assets:write` se inyecta solo al proceso protegido de
`scripts/redes/subir-imagenes.mjs`. No se guarda en instrucciones, Git,
argumentos, salidas, registros ni en el contexto del modelo. El MCP conserva su
autorización oficial separada. Los IDs no secretos y el estado de la operación
también deben permanecer fuera del repositorio si identifican cuentas reales.

Una configuración concreta en macOS es guardar la API key como contraseña
genérica de Keychain con servicio `donde-aprendo-aws-buffer-assets` y cuenta del
usuario local, y ejecutar el comando con una asignación de entorno solo para el
proceso hijo:

```sh
ORG_ID='ID_DE_ORGANIZACION_VERIFICADA'
BUFFER_API_KEY="$(security find-generic-password -a "$USER" -s 'donde-aprendo-aws-buffer-assets' -w)" \
BUFFER_ORGANIZATION_ID="$ORG_ID" \
node scripts/redes/subir-imagenes.mjs portada.jpg guia.jpg
unset ORG_ID
```

Desactiva el trazado de shell antes de ejecutar. Conserva únicamente la
organización y los IDs devueltos por el cargador en el registro privado.

## Medios y borradores

El operador prepara dos JPEG propios y distinguibles. El comando valida la
decodificación completa, el límite inicial de 5.000.000 bytes y el orden antes
de hacer transferencias. Se ejecuta con las rutas ya ordenadas:

```sh
node scripts/redes/subir-imagenes.mjs portada.jpg guia.jpg
```

La carga usa el servicio Tus oficial de Buffer y devuelve IDs de activos solo
cuando el lote completo está listo. Un rechazo, desconexión, respuesta
incompleta, tiempo límite o ID inválido detiene el lote y no permite crear un
borrador parcial.

Para cada canal, la marca de prueba y el canal forman una reserva local privada y
persistente, sin usar la fecha como sustituto. Antes de cargar o crear, se
distingue el estado:

- Sin reserva: crear un recibo estable con estado `prepared`.
- Preparada (`prepared`): reutilizar el lote completo de la marca o cargarlo
  si aún no existe. Si la carga falla, continuar en `prepared` hasta corregirla.
- Iniciada (`started`): volver a verificar el vínculo y reconciliar el resultado
  remoto según los IDs originales de los activos. Mantener la reserva abierta
  mientras el resultado siga incierto.
- Confirmada: volver a leer el recibo remoto.

Guardar el lote de dos IDs ordenados en el registro y marcar cada destino
`started` justo antes de llamar a `create_post`. Todos los destinos preparados
de una misma marca reutilizan ese lote.

Un único escritor puede avanzar la reserva. El registro sobrevive al cierre de
la conversación y no se reemplaza por memoria del modelo.

La creación usa el MCP oficial con `schedulingType: automatic` y
`saveToDraft: true`, además del canal, texto, activos y metadatos
de servicio requeridos. En Instagram se incluye el tipo de feed que requiere el
canal: `metadata.instagram.type: post` y
`metadata.instagram.shouldShareToFeed: true`. Si el esquema vigente exige
`mode`, se usa `addToQueue`; de lo contrario se omite. No se envían `shareNow`,
`shareNext`, `customScheduled`, `dueAt`, `notification` ni fechas futuras. El
texto de prueba puede seguir este patrón,
con tuteo y sin datos privados:

```text
Prueba privada Dónde Aprendo AWS 2026-12-13 a1b2. Aprende con recursos de AWS y encuentra más en dondeaprendoaws.com.
```

## Relectura y recuperación

La respuesta de creación no es evidencia independiente. Después de cada
creación se persiste el ID y se ejecuta `get_post` por separado. La lectura debe
confirmar el canal y la identidad correctos, el texto, `status: draft`, ambos
activos en orden y la organización prevista. Una lectura final paginada debe
mostrar exactamente un borrador nuevo de la marca por canal y ningún envío,
programación, recordatorio o modificación de contenido anterior.

Si se pierde la respuesta, se conserva la reserva incierta y no se repite la
creación. En la siguiente ejecución, el único escritor busca por marca, canal,
ventana de tiempo, texto, estado y los IDs originales de activos en su orden.
Solo una coincidencia inequívoca permite adoptar el ID y volver a leerlo. Un
resultado vacío, incompleto o ambiguo mantiene la reserva abierta y se informa
al operador. Una discrepancia de identidad o cualquier efecto prohibido detiene
todo el canal sin borrar ni editar automáticamente.

## Evidencia y documentación primaria

La aceptación debe guardar, en un lugar privado, la revisión ejecutada, hora,
marca, IDs de borradores, lecturas independientes, inventarios previo y final,
resultado de cada corte y cualquier bloqueo. No se guardan claves, cookies,
capturas de cuentas ajenas ni contactos privados. Esta documentación no afirma
que Buffer o las cuentas ya hayan sido conectados o verificados.

La implementación sigue la [skill de redes sociales](../../.agents/skills/redes-sociales/SKILL.md)
y las decisiones aprobadas de la fase. Las fuentes primarias son la [carga de
archivos de Buffer](https://developers.buffer.com/guides/hosting-media.html),
el [servidor MCP de Buffer](https://developers.buffer.com/guides/integrations/mcp.html),
[la integración oficial con Codex](https://developers.buffer.com/guides/integrations/chatgpt.html),
la guía para [crear borradores](https://developers.buffer.com/examples/create-draft-post.html)
y las [buenas prácticas de medios de X](https://docs.x.com/x-api/media/quickstart/best-practices).
