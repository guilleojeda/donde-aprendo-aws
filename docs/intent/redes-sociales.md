# Borradores de redes sociales en Buffer

La operación de prueba de Dónde Aprendo AWS carga dos JPEG propios en orden
desde la Mac y guarda un borrador por canal en Buffer Free. El resultado aceptable es exactamente un
borrador identificable en Instagram profesional, la página de LinkedIn y la
cuenta de X, con los dos medios en el orden enviado. La prueba de operación
desatendida requiere observar una ejecución programada desde la Mac.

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

## Operación y recuperación

Invoca la [skill de redes sociales](../../.agents/skills/redes-sociales/SKILL.md)
desde el checkout local con una marca única, el texto para cada red, las dos
rutas JPEG en su orden y la configuración privada. La skill verifica la
organización y el vínculo con cada perfil antes de cargar las imágenes.

El cargador valida y decodifica todos los archivos antes de la primera
transferencia. Solo devuelve una lista ordenada de IDs si todos los activos
quedan listos. Si la carga falla, corrige la causa y conserva la misma marca.

Antes de crear un borrador, conserva los IDs de medios en orden y registra
el intento por canal. Después de recibir el ID del borrador, vuelve a leerlo
y compara el estado, la identidad, el texto y los dos activos con el registro.
Si se pierde la respuesta, reconcilia primero el resultado remoto con esa
misma reserva. Adopta un ID únicamente cuando una lectura paginada devuelve
una sola coincidencia completa. Deja la reserva abierta si la lectura no
permite resolver el intento.

## Evidencia y documentación primaria

La aceptación debe guardar, en un lugar privado, la revisión ejecutada, hora,
marca, IDs de borradores, lecturas independientes, inventarios previo y final,
resultado de cada corte y cualquier bloqueo. No se guardan claves, cookies,
capturas de cuentas ajenas ni contactos privados. Esta documentación no afirma
que Buffer o las cuentas ya hayan sido conectados o verificados.

Consulta la [carga de archivos de Buffer](https://developers.buffer.com/guides/hosting-media.html),
el [servidor MCP de Buffer](https://developers.buffer.com/guides/integrations/mcp.html),
[la integración oficial con Codex](https://developers.buffer.com/guides/integrations/chatgpt.html),
la guía para [crear borradores](https://developers.buffer.com/examples/create-draft-post.html)
y las [buenas prácticas de medios de X](https://docs.x.com/x-api/media/quickstart/best-practices).
