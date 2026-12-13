---
name: redes-sociales
description: Valida borradores privados de Buffer Free con dos JPEG ordenados, identidades verificadas, carga protegida y recuperación sin duplicados.
---

# Redes sociales de Dónde Aprendo AWS

Esta skill cubre únicamente la fase 1 aprobada: cargar dos JPEG propios y
crear un borrador privado de prueba en cada uno de los tres canales de una
organización Buffer Free verificada. No publica, programa ni envía recordatorios.

El comando de carga es reutilizable para entre 1 y 20 JPEG, pero esta prueba
usa exactamente dos. La aceptación puede invocar una única tarea programada de
prueba para comprobar el contexto de ejecución. Eso no habilita la agenda
editorial recurrente.

## Alcance y entradas

Recibe del operador una edición de prueba con:

- una marca única y conocida por el operador;
- un texto por canal, en español y con tuteo;
- dos rutas JPEG en el orden que se debe conservar;
- la organización Buffer y los tres canales ya verificados en la configuración
  privada local.

La marca, el texto y las imágenes son de prueba. No incluyas contactos,
credenciales, datos privados, material pendiente de aprobación ni contenido que
pueda confundirse con una publicación real.

Ejemplo de texto de prueba, no de una publicación efectiva:

```text
Prueba privada Dónde Aprendo AWS 2026-12-13 a1b2. Aprende con recursos de AWS y encuentra más en dondeaprendoaws.com.
```

## Configuración protegida y control de identidad

La conexión del MCP debe ser la oficial de Buffer por OAuth. En un Codex CLI
autorizado, el operador puede ejecutar una sola vez, fuera de esta skill:

```sh
codex mcp add buffer --url https://mcp.buffer.com/mcp
```

El navegador solicita iniciar sesión en Buffer y aprobar el acceso. Comprueba
la cuenta mostrada antes de aprobarla. No configures este MCP con una API key.

Antes de escribir, comprueba en la integración oficial de Buffer:

1. `get_account` devuelve la organización esperada, su plan Free y una zona
   horaria válida. Si hay más de una organización, no elijas por intuición.
2. `list_channels` y `get_channel` devuelven exactamente los tres canales
   acordados: Instagram profesional, la página de LinkedIn y la cuenta de X.
   Comprueba servicio, tipo, estado conectado y los identificadores de canal.
3. Contrasta cada canal con su identificador nativo guardado en la configuración
   privada. El nombre visible no identifica una cuenta. Si la integración no
   expone el identificador nativo, usa la comprobación independiente del vínculo
   de cuenta documentada para esta aceptación. Si tampoco hay evidencia
   independiente suficiente, detente y pide la verificación al operador.
4. Lee de forma paginada los borradores y la cola previos de esos canales. No
   edites ni elimines elementos existentes.

Detente sin cargar ni crear nada si falta una capacidad, la organización no es
Free, un canal está desconectado, una identidad no coincide, aparece una cuenta
personal, la autorización requiere renovación o el resultado es ambiguo.

La API key de activos solo puede existir en el entorno protegido del proceso
local que ejecuta `scripts/redes/subir-imagenes.mjs`. No la pongas en esta
skill, argumentos, archivos del repositorio, stdout, stderr, registros ni
mensajes al modelo. La integración MCP usa su conexión oficial y no recibe esa
API key. Mantén los identificadores y cualquier estado de operación fuera de
Git.

Una forma concreta de mantenerla solo en el proceso es guardarla como contraseña
genérica de macOS Keychain con servicio `donde-aprendo-aws-buffer-assets` y
cuenta del usuario local. El valor nunca aparece en el comando ni en la salida:

```sh
ORG_ID='ID_DE_ORGANIZACION_VERIFICADA'
BUFFER_API_KEY="$(security find-generic-password -a "$USER" -s 'donde-aprendo-aws-buffer-assets' -w)" \
BUFFER_ORGANIZATION_ID="$ORG_ID" \
node scripts/redes/subir-imagenes.mjs portada.jpg guia.jpg
unset ORG_ID
```

La asignación `BUFFER_API_KEY=...` solo se hereda al proceso hijo. Desactiva
el trazado de shell antes de ejecutar y conserva únicamente la organización y
los IDs devueltos por el cargador en el registro privado.

## Reserva persistente antes de cualquier transferencia

La marca de prueba y el canal forman la clave de la reserva. No uses la fecha
como sustituto ni generes una segunda marca para el mismo canal. Antes de cargar
o crear, abre el registro local persistente y distingue estos casos:

- **Sin reserva:** crea una única reserva privada y un recibo estable para la
  marca y el canal en estado `prepared`.
- **Preparada (`prepared`):** todavía no se intentó crear. Si ya se guardó el
  lote completo, reutilízalo. Si la carga falló antes de crear, corrige la causa
  y vuelve a cargar bajo la misma reserva.
- **Iniciada (`started`):** reconcilia primero el resultado remoto. Usa la organización,
  canal, marca, texto y los IDs de activos originales en el orden persistido;
  nunca cargues ni crees mientras el resultado siga incierto.
- **Confirmada:** vuelve a leer el recibo remoto y no cargues ni crees otra vez.

Todas las reservas de una marca comparten un lote. Si ya existe una carga
completa en el registro, usa sus IDs en el orden original para los destinos
preparados. Concilia los destinos iniciados antes de decidir si falta cargar un
lote. Una búsqueda vacía por sí sola deja el intento en estado `started`.

## Preparar y cargar los medios

Genera o conserva dos imágenes JPEG propias y distinguibles. Valida ambas antes
de transferirlas, incluida su decodificación completa, y aplica el límite común
de 5.000.000 bytes por imagen. El nombre enviado debe ser el nombre base, sin
rutas. No cambies los bytes después de calcular las huellas.

Con el entorno protegido ya preparado, ejecuta el comando una sola vez y en el
orden editorial:

```sh
node scripts/redes/subir-imagenes.mjs portada.jpg guia.jpg
```

El comando debe cargar secuencialmente cada archivo por Tus a
`https://uploads.buffer.com/uploads`, con la organización validada, y cancelar
una solicitud que no termina en 15 segundos, incluido el cuerpo de la
respuesta. Debe detenerse ante rechazo, desconexión, respuesta incompleta,
estado no listo o ID vacío. Solo si todos terminan correctamente devuelve JSON
con la organización y los IDs de activos en el mismo orden de entrada.

Solo un lote completo permite crear borradores. Si falla una carga, deja los
destinos sin intentos de creación en `prepared` y registra el fallo. Conserva
las huellas y los IDs únicamente en el registro privado de la operación.

## Persistir la reserva y mantener un único escritor

Antes de cada llamada de creación, vuelve a verificar el vínculo con el canal y
guarda en la reserva la marca, organización, canal, identidad nativa, texto,
huellas e IDs de los dos activos en orden, hora e inventario previo. Marca
`started` justo antes de llamar. Conserva el historial del intento y su recibo
al actualizarlo.

Solo un escritor puede avanzar una reserva. Antes de reanudar, lee el estado
persistido y vuelve a verificar la identidad. La conversación, stdout y una
variable en memoria no sustituyen este registro. Una reserva iniciada obliga a
conciliar el resultado remoto antes de cualquier nueva creación.

## Crear solamente un borrador

Usa únicamente el MCP oficial de Buffer y comprueba que la conexión expone
`get_account`, `list_channels`, `get_channel`, `list_posts`, `create_post` y
`get_post` antes de escribir. Para cada canal realiza como máximo una llamada de
creación con:

```yaml
channelId: CANAL_VERIFICADO
schedulingType: automatic
saveToDraft: true
text: "Prueba privada Dónde Aprendo AWS 2026-12-13 a1b2. Aprende con recursos de AWS y encuentra más en dondeaprendoaws.com."
assets:
  - image: { id: ACTIVO_DE_PORTADA }
  - image: { id: ACTIVO_DE_GUIA }
metadata:
  instagram:
    type: post
    shouldShareToFeed: true
```

Incluye solo los metadatos requeridos por cada servicio. El bloque de Instagram
se usa únicamente para ese canal; para esta prueba su tipo es `post` y
`shouldShareToFeed` es `true`. No inventes valores de identidad. Mantén los dos
activos en el orden de la entrada.

`saveToDraft: true` y `status: draft` son obligatorios. Omite `mode` si el
esquema actual lo permite. Si el esquema exige un valor para crear el borrador,
usa solo `addToQueue`; nunca `shareNow`, `shareNext` ni `customScheduled`. No
envíes `dueAt`, `notification`, fecha futura, recordatorio, publicación nativa
ni ninguna operación de edición, borrado o aprobación. El indicador
`saveToDraft` debe impedir que el post entre en la cola.

No consideres suficiente la respuesta de `create_post`. Persiste su ID si se
recibe y vuelve a leerlo con `get_post` en una llamada independiente. Confirma
organización, canal, identidad, texto, estado `draft`, los dos activos y su
orden. Compara además el inventario final paginado con el inventario previo:
debe existir exactamente un borrador nuevo de esta marca por canal y ningún
elemento programado, enviándose, enviado, con recordatorio o ajeno modificado.

## Recuperar una respuesta perdida

Si se pierde el resultado después de una llamada de creación, conserva la
reserva en estado incierto. No vuelvas a llamar a `create_post`. En otra
ejecución, con el mismo escritor, busca de forma paginada en el canal correcto
por marca, texto, ventana temporal, estado `draft` y los dos IDs de activos
originales, en su orden.

- Una única coincidencia inequívoca permite adoptar su ID, persistirlo y leerlo
  con `get_post`.
- Una búsqueda vacía, incompleta o con más de una coincidencia deja la reserva
  abierta y requiere aviso al operador.
- Si el resultado demuestra rechazo definitivo sin escritura y el escritor
  anterior terminó, conserva la evidencia y vuelve a validar antes de continuar
  con el mismo recibo. Nunca supongas que un vacío significa que no hubo efecto.

Una reconexión no libera reservas antiguas. Si la identidad, organización,
canal, estado o medios no coinciden, detente sin crear, editar ni borrar nada.
Un efecto prohibido o desconocido es una incidencia, no una invitación a
repararlo con otro envío.

## Resultado y límites

Entrega solo un resumen saneado con estados, IDs remotos, huellas y evidencia
de lectura. Nunca incluyas secretos ni el contenido privado de la cuenta.
Declara la fase incompleta si falta una identidad verificable, una lectura
independiente, la reconciliación de una reserva o la prueba de que no hubo
efectos prohibidos.

Esta fase parte de cuentas creadas por el titular y valida una conexión preparada
para la prueba. La agenda editorial queda para fases posteriores. La skill no
elige contenido editorial, publica, programa, mide crecimiento, modifica el
sitio, usa Zernio ni implementa fases posteriores.

## Documentación primaria

- [Carga de archivos de Buffer](https://developers.buffer.com/guides/hosting-media.html)
- [Servidor MCP de Buffer](https://developers.buffer.com/guides/integrations/mcp.html)
- [Integración oficial de Buffer con Codex](https://developers.buffer.com/guides/integrations/chatgpt.html)
- [Crear un borrador en Buffer](https://developers.buffer.com/examples/create-draft-post.html)
- [Buenas prácticas de medios de X](https://docs.x.com/x-api/media/quickstart/best-practices)
