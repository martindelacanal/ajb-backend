# Operación de Olimpiadas

## Publicación y privacidad

Una edición aparece sin iniciar sesión cuando `eliminado = 0`, `habilitado = 'Y'` y `publicada_publico = 1`. Las nuevas ediciones quedan publicadas **por defecto** (`publicada_publico = 1`) para promocionar las Olimpiadas. La administración puede ocultar una edición expresamente desde su configuración; editar otros campos no cambia esa decisión. El vencimiento de las fechas no retira una edición del portal público ni invalida su enlace compartido.

La migración `migrar-olimpiadas-publicacion.js` cambia el valor por defecto y publica, una sola vez, las ediciones existentes habilitadas y no eliminadas, incluida «Olimpiadas 2026». El texto de edición «Demo» no condiciona su visibilidad. La migración respalda los valores anteriores y registra cada publicación en el historial. Su marca persistente evita que una nueva ejecución vuelva a publicar una edición ocultada posteriormente por la administración.

El portal público permite consultar ediciones anteriores, cronograma, sedes, actividades, secciones visibles, noticias publicadas cuya fecha de publicación ya llegó, enlaces, fotos, videos, reglamentos, fixture y partidos en vivo. La publicación del sorteo se controla además con `sorteo_publicado`.

El **medallero** y las **tablas de posiciones** se reservan: mientras `olimpiada.medallero_publicado = 0` el medallero sólo lo ve la administración provincial (admin y admin-central); afiliados, departamentales, veedores y público reciben una respuesta vacía con `reservado: true`. Las posiciones por partidos sólo salen de la gestión con `olimpiada.posiciones_publicas = 1`. Ambos interruptores están en Fixture › Medallero (`PUT /olimpiadas/:id/competicion/ajustes`).

Los oponentes se muestran públicamente como departamentales o como equipos interdepartamentales (con su nombre combinado). `mostrar_nombres_publico = 1` es una autorización explícita por partido; sólo la administración puede cambiarla. Los colaboradores no pueden publicar nombres. Un partido legado sin departamental identificada muestra «A confirmar», aunque tenga un nombre cargado en el campo libre; un lado que todavía depende de otro resultado muestra el texto que arma el sistema («Ganador de Semifinal 1», «1.º de Zona A»). Se excluyen de los partidos públicos las referencias a inscripciones, observaciones privadas y campos que no estén expresamente permitidos. No se publican DNI, salud, certificados, datos de inscripción, compradores de bonos ni cuentas de colaboradores. Los contactos de organización cargados en la sección de datos útiles sí forman parte del contenido de la edición publicada.

Las respuestas de seguimiento llevan `Cache-Control: no-store`. El cliente vuelve a consultar los resultados periódicamente: no existe una conexión de eventos del servidor ni un proceso de actualización independiente.

## Inscripciones y gafetes

Las solicitudes de afiliados se crean «En revisión» (`PENDIENTE`) y requieren la aprobación del personal autorizado en todas las ediciones. La API ignora `olimpiada.requiere_aprobacion` al crear o editar la edición y en Bonos › Reglas, y lo devuelve fijo en 1 en todas sus respuestas (también en `GET /olimpiadas/actual`). La columna se conserva por historial: una edición que haya quedado en 0 (se podía apagar en Bonos › Reglas antes del 22/10) se corrige a 1 la próxima vez que se guarda la edición (`PUT /olimpiadas/:id`, que deja historial). Si el afiliado edita una inscripción aprobada y cambia algún dato (categoría, disciplinas, acompañantes, ficha sanitaria, observaciones, lugar de trabajo, foto o certificado), vuelve a `PENDIENTE` y el personal recibe el aviso «… actualizada y de vuelta en revisión» con lo que cambió; el historial registra el motivo. Guardar sin cambios no modifica el estado, no reescribe datos ni deja historial. Para decidir si hubo cambios, los textos ignoran los espacios de los extremos y el tipo de salto de línea, el documento de un acompañante se compara sólo con sus dígitos, el vínculo vacío equivale a «Otro» y los bonos calculados por edad no cuentan. Los bonos que el personal fijó a mano se conservan mientras el afiliado no cambie los datos de ese acompañante. Las ediciones del personal no cambian el estado. La respuesta de `PUT /olimpiadas/inscripciones/:id` informa `hubo_cambios`, `volvio_a_revision` y el `estado` final. El detalle de la inscripción trae una `version` (el estado y todo lo que el formulario reenvía) y el formulario la devuelve al guardar: si no coincide, alguien cambió la inscripción mientras estaba abierta y el PUT responde 409 sin guardar nada (sin `version`, se guarda como antes). La presión arterial es obligatoria también al editar: en blanco, el PUT responde 400 como el alta. Sólo una inscripción aprobada (`VALIDADO`) puede elegirse como participante individual o generar un gafete. El afiliado descarga su propia credencial; administración y personal autorizado pueden generar las de la edición o su departamental según sus permisos. El PDF incluye identificación, foto cuando existe y disciplinas, sin información médica.

## Disciplinas

En fixture, medallero y asignación de veedores sólo aparecen las disciplinas que se juegan: las de un tipo con `olimpiada_disciplina_tipo.competitiva = 1` y `habilitado = 'Y'`. Las categorías que no son deporte (Acompañante, Coordinación, Organización, Prensa) siguen existiendo para las inscripciones, pero no entran en la competencia. «Acompañante de afiliadx» se retiró del catálogo (los acompañantes se cargan dentro de la inscripción del afiliado).

Cada disciplina dice cómo se carga su resultado (`olimpiada_disciplina.tipo_marcador`, editable en su ficha):

| Valor | Deportes | Qué se carga |
| --- | --- | --- |
| `TANTOS` | fútbol, básquet, hándbol, truco… | un número por lado |
| `SETS` | vóley, pádel, tenis, tenis de mesa… | el tanteo de cada set (`olimpiada_partido.sets`, JSON `[[25,18],[25,20]]`); el resultado global (2 a 0) se cuenta solo |
| `GANADOR` | ajedrez, baile, pesca… | sólo quién ganó (o empate), sin puntaje |

El reglamento de una disciplina es texto y, opcionalmente, un PDF (`reglamento_archivo`, campo `REGLAMENTO`).

### Disciplinas que no se juegan 1 contra 1

Maratón, natación, pesca y póker no tienen llaves ni partidos. `olimpiada_disciplina.formato_competencia` dice cómo se compite (propio del deporte, se cambia en la ficha de la disciplina con «Cómo se compite»):

| Valor | Disciplinas | Cómo se organiza | Qué se carga |
| --- | --- | --- | --- |
| `PARTIDOS` | el resto | torneos y partidos (lo de siempre) | resultado de cada partido |
| `TIEMPO` | maratón, natación | categorías (rango de edad, sexo, estilo, distancia) | el tiempo de cada participante |
| `PESCA` | pesca | un listado de participantes y una categoría por cada premio | los participantes (una sola vez) y los ganadores de cada categoría, elegidos a mano |
| `MESAS` | póker | mesas | quién se sienta en cada mesa y los tres ganadores |

Cada categoría o mesa es una fila de `olimpiada_prueba` (nombre, aclaración, día y hora opcionales, estado `PROGRAMADA` / `EN_JUEGO` / `FINALIZADA`) y cada persona una fila de `olimpiada_prueba_participante` (nombre, departamental y, si se eligió entre las inscripciones aprobadas, `inscripcion_id`). La carga previa de participantes es opcional: se los puede agregar junto con su resultado.

**Un día y una hora por disciplina.** Maratón, natación y pesca se disputan todas juntas: el día y la hora se cargan una sola vez para toda la disciplina (`PUT /olimpiadas/:id/disciplinas/:disciplinaId/competencia` con `fecha` y `hora_inicio`) y se guardan en todas sus categorías; una categoría nueva toma los de las demás. Las pantallas los muestran una vez, en el encabezado de la disciplina, y no en cada categoría. En pesca la competencia es una sola, así que el mismo endpoint cambia también el estado de todas sus categorías (`estado`); en maratón y natación el estado sigue siendo de cada categoría. Las mesas de póker conservan su día y su hora propios.

- **Por tiempo.** El tiempo se guarda en milésimas (`tiempo_ms`); la API lo acepta en milésimas o como texto («1:02:03», «32:05,48»). La lista se ordena sola de menor a mayor; los tres primeros llevan oro, plata y bronce. Un empate comparte el puesto y la medalla, y el puesto siguiente salta (1.º, 2.º, 2.º, 4.º). Quien no tiene tiempo queda al final, sin puesto.
- **Pesca.** Los que pescan son los mismos en todas las categorías: se cargan una sola vez, en la disciplina (`prueba_id` en `NULL`; el listado sale en `competidores`). Cada categoría es un premio («Mayor peso total», «Mayor cantidad de piezas», «Pieza de mayor peso»…) y sus ganadores —oro, plata y bronce— se eligen a mano entre esos participantes (`PUT /olimpiadas/pruebas/:pruebaId/ganadores` con `ganadores: [{ participante_id, marca }, …]`; `null` deja un puesto sin definir). La `marca` es un texto libre y opcional de hasta 60 caracteres («12 piezas», «4,350 kg») que se muestra junto al ganador. Se guardan en `olimpiada_prueba_ganador` (un puesto y una persona por categoría). La misma persona puede ganar varias categorías. Quitar a un participante deja sin definir los puestos que tenía; eliminar una categoría borra a sus ganadores y no toca a los participantes. Las columnas `piezas` y `peso_gramos` quedaron sin uso (hasta el 25/11/2026 pesca llevaba dos tablas por categoría, calculadas con esos datos).
- **Póker.** Los jugadores se cargan en la disciplina; mientras no tengan mesa quedan «sin mesa» (`prueba_id` en `NULL`). Cada mesa admite hasta 14. Levantar a un ausente de la mesa lo deja sin mesa; eliminarlo lo saca del torneo. Los tres ganadores se eligen a mano (`puesto` 1, 2 o 3), sin llevar fichas ni puntos. Eliminar una mesa no elimina a sus jugadores.

**Qué se publica.** Estas disciplinas muestran nombre y apellido, departamental y resultado de cada participante en el portal, sin iniciar sesión: es la premiación. No se publica ningún otro dato de la inscripción. Con mesas armadas el portal muestra sólo a los jugadores sentados.

**Quién carga.** La administración provincial y los veedores de la disciplina (con la carga abierta, igual que los resultados de los partidos): categorías y mesas, participantes, resultados, día y hora, estado y ganadores. Sólo la administración cambia cómo se compite, y no se puede cambiar mientras la edición tenga cargados partidos (o categorías y participantes) de esa disciplina. Cada cambio queda en el historial de la disciplina (entidades `PRUEBA` y `PRUEBA_PARTICIPANTE`; el día, la hora y el estado de toda la disciplina, en `DISCIPLINA_INFO` con los campos `dia_hora_competencia` y `estado_competencia`).

**En vivo.** Una categoría o una mesa `EN_JUEGO` cuenta como «en vivo»: suma en `conteos.en_vivo` del portal, en `en_vivo` de la disciplina y sale en `pruebas_en_juego` de `…/en-vivo`.

**Medallero.** Estas disciplinas suman solas al medallero por departamental, igual que las de partidos, y todo se puede modificar:

- Cada categoría aporta sus primeros puestos (oro, plata y bronce, y los siguientes si la edición les asigna puntos). En pesca, los ganadores elegidos en cada categoría. En póker, los tres ganadores elegidos. Son medallas `origen = 'AUTO'` y se recalculan con cada resultado, categoría o ganador que cambia.
- Cada medalla es de una persona: dos corredores de la misma departamental en el podio son dos medallas, y una departamental puede ganar el oro de dos categorías (en pesca, incluso con la misma persona). `olimpiada_medalla` guarda de dónde salió cada una (`prueba_id`, `participante_id`, `clave_origen`; `criterio` quedó sin uso) y su clave única incluye ese origen. Un empate reparte dos medallas iguales con los puntos completos. Sin departamental no hay medalla.
- **Natación individual.** Los 25 y los 50 metros son pruebas separadas en cada categoría de sexo y edad. Primero se toma la mejor medalla de cada nadador. Luego cada departamental suma como máximo la mejor medalla elegible de cada prueba. Dos bronces de Masculino C, uno en 25 y otro en 50 metros, suman ocho puntos si los ganaron dos personas distintas y cuatro si los ganó la misma. Si una persona logra dos preseas iguales, se elige la distancia que permita computar otra medalla elegible. Las postas se computan por separado.
- Para identificar a la misma persona entre distancias se usa la inscripción. En las cargas sin inscripción se compara el nombre completo dentro de la misma departamental y categoría de sexo y edad. En una adjudicación manual a una departamental, el resultado por tiempo permite identificar a la persona si coincide de forma única en prueba, puesto y departamental. Un empate ambiguo o un homónimo sin inscripción conserva el aporte sujeto al límite de su prueba.
- **Que una categoría no sume.** `olimpiada_prueba.suma_medallero`: `TODO` (por defecto) o `NADA`. Lo decide la administración al crear o editar la categoría; un veedor no lo cambia. (La columna también admite `PIEZAS` y `PESO`, de cuando pesca llevaba dos tablas: hoy cuentan como `TODO`.)
- **Cambiar los puntos de una medalla.** En Fixture › Medallero, el lápiz permite fijar el aporte exacto de esa medalla a la departamental, incluso si la regla automática de natación le asigna cero. Escribir 0 o borrar el número y guardar deja la medalla con 0 puntos. «Restaurar puntaje automático» vuelve a aplicar la regla de la prueba. Estos ajustes sólo cambian los puntos de esa medalla. La API recibe el valor numérico en `puntos_manual` mediante `PUT /olimpiadas/medallas/:medallaId/puntos`, o `null` para restaurar el cálculo automático.
- Si una corrección posterior de los resultados cambia quién ocupa un puesto automático, ese puesto de la categoría conserva los puntos ajustados por la organización.
- **Cargar la disciplina a mano.** También como en cualquier disciplina: desde ese momento no se recalcula hasta elegir «volver al cálculo automático». A mano, una departamental ocupa cada puesto una sola vez.

Las medallas que se ven junto a cada participante son siempre las de su categoría, sume o no al medallero.

El servidor funciona aunque la migración todavía no se haya aplicado: mientras falten la columna o las tablas, ninguna disciplina figura por categorías y las escrituras responden 503. Lo mismo con su tercera tanda: sin `olimpiada_prueba_ganador`, pesca muestra su listado de participantes y sus categorías sin ganadores, y elegirlos responde 503. Vuelve a comprobarlo solo (cada 30 segundos), sin reiniciar.

## Torneos, lugares e instancias

`olimpiada_lugar` y `olimpiada_instancia` son catálogos reutilizables entre ediciones. Los lugares distinguen predio, nombre del espacio/cancha, dirección y mapa. Los datos importados de Miramar 2025 son referencias históricas: verificar disponibilidad para cada nueva edición. Crear una disciplina en el catálogo no la habilita automáticamente para una edición.

Sedes y lugares pueden llevar el punto marcado en el mapa (`lat`, `lng`) además del enlace. Cada partido sale con los datos de su cancha y de su sede (la del partido o, si no tiene, la de la disciplina) para abrir el «cómo llegar» desde el fixture.

Un torneo pertenece a una edición y disciplina; admite formato `ELIMINACION`, `GRUPOS`, `LIGA` o `MIXTO`, y una lista ordenada de instancias. Se pueden reutilizar y ordenar fases de grupos, octavos, cuartos, semifinal, tercer puesto y final, además de crear otras. No se permite quitar una instancia que todavía contiene partidos ni cambiar la disciplina de un torneo que tiene partidos.

Cada partido admite fecha, hora de inicio y fin, sede, lugar específico, fase, zona, torneo, disciplina y dos rivales. Cada rival es una departamental, un **equipo interdepartamental**, una inscripción aprobada en esa misma edición y disciplina, o un lugar que se completa solo (ver más abajo). El sistema deriva nombre y departamental desde la inscripción, evitando referencias mezcladas. El marcador acepta valores numéricos y también texto como «W.O.»; para resultados no numéricos debe elegirse el ganador expresamente.

Un partido figura **en vivo** desde que se confirma su inicio y pasa a `EN_JUEGO`. La hora programada sirve para consultar el cronograma. Al suspender un encuentro, pasa a `SUSPENDIDO`, sale del listado en vivo y conserva el marcador y los sets cargados. La suspensión registra una interrupción del encuentro, por ejemplo por lluvia. El sistema no lleva un cronómetro de juego.

La administración define el formato del torneo, crea los partidos y edita sus fases y cruces. El veedor puede corregir el horario, elegir participantes para los lados sin clasificación automática y cargar los resultados de su disciplina.

### Equipos interdepartamentales

Dos o más departamentales (hasta seis) que compiten juntas en UNA disciplina de una edición: `olimpiada_equipo` + `olimpiada_equipo_departamental`. Sin nombre propio se llaman como sus departamentales («Dolores + Mar del Plata»). En el partido ocupan un lado con `equipo1_id` / `equipo2_id` (y `departamentalN_id` en `NULL`). Llevan un escudo propio: el del sistema o el que suba la administración (`olimpiada_config.logo_interdepartamental_archivo`). Al importar partidos desde texto, un participante como «Dolores + Mar del Plata» crea o reutiliza el equipo, y un nombre que coincide con una departamental queda vinculado a ella.

### Clasificación automática

Con el cuadro precargado, **al cargar un resultado el sistema arma solo los cruces siguientes**. Cada lado de un partido puede decir de dónde sale:

- `origenN_tipo = GANADOR` o `PERDEDOR` + `partido_origenN_id`: el ganador (o el perdedor, para el tercer puesto) de otro partido de la misma disciplina y torneo.
- `origenN_tipo = POSICION` + `origenN_zona` + `origenN_posicion`: el puesto N de una zona. Se completa cuando terminaron todos los partidos con esa `zona` (victoria 3 puntos, empate 1; desempata por partidos ganados, diferencia y tantos a favor).

Mientras el origen no esté definido el lado muestra «Ganador de Semifinal 1» o «1.º de Zona A». Corregir o reabrir un resultado vuelve a calcular todo lo que depende de él; si el partido siguiente ya tenía marcador, la respuesta lo avisa. Un empate exacto en el corte de una zona también se avisa: el sistema elige por orden alfabético y la organización lo corrige a mano. Elegir a mano el participante de un lado le quita el origen (deja de actualizarse solo). No se admiten círculos (un partido que dependa de su propio resultado). La lógica es pura y está en `api/services/olimpiadas-competicion.js` (`resolverClasificacion`); se aplica en la misma transacción que guarda el partido y deja historial.

## Posiciones y medallero

La tabla de posiciones se calcula al leer los partidos y puede filtrarse por disciplina o torneo. Otorga 3 puntos por victoria y 1 por empate; informa jugados, ganados, empatados, perdidos, tantos a favor/en contra y diferencia. Ordena por puntos, victorias, diferencia, tantos a favor y nombre. Cuenta sólo partidos `FINALIZADO` con ganador/empate definido y ambos lados identificados y diferentes (departamental o equipo interdepartamental). Un encuentro interno entre afiliados de la misma departamental no suma puntos para esa tabla. Los marcadores no numéricos pueden sumar la victoria asignada, pero no tantos.

El medallero es siempre **por departamental**:

- **Puntos por puesto**: `olimpiada_puntos_puesto` (de 3 a 10 puestos; oro, plata, bronce, 4.º…). `puntos_oro/plata/bronce` de `olimpiada` se mantienen sincronizados por compatibilidad.
- **Equipos interdepartamentales**: las filas de `olimpiada_medalla` con el mismo `equipo_id` son un equipo. Cada departamental suma la medalla y los puntos del puesto se reparten entre la cantidad de departamentales (no de jugadores) según `olimpiada.medallero_division`: `EXACTA` (10 entre 3 = 3,33), `REDONDEO` (3), `ABAJO` (3), `ARRIBA` (4) o `COMPLETO` (10 cada una). Entre dos, 5 y 5. Filas sin `equipo_id` en el mismo puesto son ganadores distintos (dos bronces) y se llevan los puntos completos.
- **Cálculo automático**: en cada disciplina con una única final, la final define oro y plata y el partido por el tercer puesto, bronce y cuarto (`origen = 'AUTO'`). Se recalcula al cargar o corregir resultados.
- **Carga manual**: la administración puede fijar los ganadores de cada puesto (`origen = 'MANUAL'`); desde ese momento esa disciplina no se recalcula sola hasta que elija «volver al cálculo automático». También puede ajustar a mano los puntos que una medalla le suma a una departamental (`puntos_manual`).
- **Historial**: cada cambio de medallas, puntos, regla de reparto y publicación queda en `olimpiada_historial` (entidades `MEDALLA` y `AJUSTE`), consultable en `GET /olimpiadas/:id/competicion/historial?ambito=medallero`.

## Veedores

Las cuentas de veedor se guardan en `olimpiada_voluntario` (el nombre de las tablas y de las rutas `…/voluntarios` es anterior), separadas de los usuarios generales, y se reutilizan en futuras ediciones mediante asignaciones de edición y disciplina. Una disciplina puede tener varios veedores; el fixture muestra sus nombres.

**Veedores con cuenta en Mi AJB (lo habitual).** La administración busca la cuenta y la vincula (`usuario_sistema_id`). La persona entra a Mi AJB con su documento y contraseña de siempre, va a Olimpiadas y presiona el botón «Veedor»: `GET /olimpiadas/veedor/mi-acceso` decide si se muestra y `POST /olimpiadas/veedor/ingresar` abre la sesión de veedor sin pedir otra clave. Esa sesión sigue siendo la limitada (firma y audiencia propias): sólo los partidos de sus disciplinas, sin acceso al resto del sistema ni al medallero. La vinculación conserva su rol y contraseña habituales; desde Olimpiadas sólo se administran sus asignaciones y la habilitación.

**Veedores invitados (sin cuenta en Mi AJB).** La administración crea nombre, usuario y contraseña. A pedido de la organización la contraseña puede ser de un solo carácter («1», «123»): los veedores usan el teléfono y la cuenta dura lo que dura el evento. El correo es opcional; sin correo la cuenta guarda una dirección interna (`veedor-<usuario>@cuentas.internas.invalid`) que nunca se muestra ni recibe mensajes, y el usuario y la clave se entregan en persona. Riesgo aceptado: una clave tan corta se puede adivinar; lo acotan el límite de intentos de ingreso, el alcance (sólo resultados de sus disciplinas, sólo mientras la carga está abierta) y el historial de cada cambio.

La **escritura** de un veedor se habilita entre las fechas de inicio y fin de la edición inclusive (fecha civil de Buenos Aires) o cuando la administración activa `olimpiada.veedores_carga_abierta` (para precargar o probar antes del evento). Fuera de eso conserva sólo lectura de sus disciplinas. La administración siempre puede corregir información histórica con auditoría.

El envío de bienvenida es una acción explícita, individual o por selección de cuentas. **Para cuentas invitadas con correo, cada envío exitoso genera una nueva contraseña, la comunica por correo y revoca las sesiones previas de esa cuenta.** Un envío fallido no reemplaza la contraseña. La bienvenida incluye el enlace directo de veedores. Las cuentas vinculadas ingresan allí con su documento y contraseña habituales. Una cuenta sin correo no admite bienvenida.

El acceso de invitados en `/olimpiadas-veedores/ingresar` reutiliza el módulo de login con textos específicos (las direcciones anteriores `/olimpiadas-colaboradores…` redirigen). Se puede mantener la sesión, recuperar la contraseña por código de correo y registrar claves de acceso (huella, rostro o PIN). Los códigos y renovaciones se guardan como hashes; el cierre de sesión revoca el acceso en el servidor. Los bloqueos y cambios de contraseña de la cuenta Mi AJB vinculada se comprueban también en sus accesos de veedor.

La pantalla del veedor (`/olimpiadas-veedores/:id`) muestra sólo su disciplina y sus partidos, sin los menús del resto del sistema, pensada para el teléfono. `/olimpiadas-veedores/configuracion` muestra los datos mínimos de una cuenta invitada.

El historial registra actor, fecha, campo y valores anteriores/nuevos de partidos, torneos y equipos. Para veedores incluye nombre y número de cuenta en la observación; no guarda contraseñas. El historial de competición admite filtro por disciplina y páginas de 50 registros.

## Videos

Cada edición admite hasta 40 videos MP4, WebM o MOV. El límite es de 1 GB (1.073.741.824 bytes) por video al subir archivos o carpetas desde el dispositivo o al importar desde Google Drive. La API registra los metadatos en `olimpiada_video` y guarda los videos en S3 bajo `olimpiadas/videos/`.

Los videos admiten los mismos campos de galería que las fotos (`epigrafe`, `disciplina_id`, `partido_id`, `fecha`, `etiquetas` y `departamentales`). Se pueden enviar al iniciar la carga, al importar desde Drive o al editar un video. Los listados público y de gestión de videos aceptan los cinco filtros de las fotos y devuelven los videos coincidentes en un arreglo. La migración `scripts/migrar-olimpiadas-galeria.js` agrega los campos opcionales a los videos y el enlace público de Drive a la edición. Para aplicarla se usa `--confirm=OLIMPIADAS_GALERIA`.

El navegador inicia la carga con `POST /olimpiadas/:id/videos` y envía partes de 8 MiB mediante `PUT /olimpiadas/videos/:videoId/partes/:n`. La API verifica el formato en la primera parte y envía a S3 cada parte con su número. Se puede reintentar una parte individual y también la confirmación final mediante `POST /olimpiadas/videos/:videoId/completar`. Para cancelar una subida pendiente se usa `DELETE /olimpiadas/videos/:videoId?cancelar=1`.

La descarga de cada video desde Drive admite hasta 10 minutos. En Nginx, usar `proxy_read_timeout 660s` en la ruta `/api/olimpiadas/<id>/drive/video` para dar tiempo a que la API responda.

Si un video publicado quedó sin portada, la API puede generar una WebP a partir del primer fotograma y guardarla en S3. Para habilitar esa tarea en el servidor Ubuntu, instalar el paquete `ffmpeg` (`sudo apt-get install --no-install-recommends ffmpeg`) antes de iniciar la API. Se usa `/usr/bin/ffmpeg`, con `OLIMPIADAS_FFMPEG` como alternativa para otro entorno. Cada proceso de la API prepara una portada a la vez y limita cada intento a 16 MiB de lecturas parciales de S3 y 15 segundos de extracción. El listado indica `poster_en_proceso` mientras se prepara la imagen.

Tanto el portal público como el de gestión reciben dos direcciones firmadas por seis horas. El reproductor usa `url` para pedir a S3 los rangos que necesita. El enlace `descarga_url` entrega el archivo original desde S3 con un nombre basado en el título del video. Las fotos admiten hasta 15 MB cada una (80 MB por tanda).

## Gafetes

El gafete en PDF lleva un QR. Quien lo escanea abre `/olimpiadas-publicas/gafete/<número>-<firma>` y ve, sin iniciar sesión, si la inscripción sigue aprobada y en qué disciplinas participa (lo mismo que el gafete lleva impreso, sin foto ni datos médicos). La firma (HMAC del número con el secreto del sistema) impide consultar otras inscripciones cambiando el número. El gafete impreso sigue sirviendo sin señal: el QR es una verificación adicional.

## API

Todas las rutas siguientes están bajo `/api`.

| Acceso | Rutas principales |
| --- | --- |
| Público | `GET /olimpiadas/publico/ediciones` |
| Público por edición | `GET /olimpiadas/publico/:id/{portal,fixture,en-vivo,torneos,posiciones,medallero,novedades,eventos,sedes,contactos,secciones,enlaces,fotos,videos,premios}` y `/bonos/reglas` (posiciones y medallero vacíos hasta que se publiquen) |
| Verificación de gafete | `GET /olimpiadas/publico/gafete/:codigo` |
| Competición, sesión general o colaboración | `GET /olimpiadas/:id/{fixture,en-vivo,torneos,posiciones}` |
| Gestión de competición | `GET /olimpiadas/:id/competicion/catalogos` y `/competicion/historial` |
| Torneos | `POST /olimpiadas/:id/torneos`, `PUT/DELETE /olimpiadas/torneos/:torneoId` |
| Partidos | `POST /olimpiadas/:id/partidos`, `POST /olimpiadas/:id/partidos/importar`, `PUT/DELETE /olimpiadas/partidos/:partidoId`, `PUT /olimpiadas/partidos/:partidoId/resultado` |
| Catálogos, sólo administración | `GET/POST /olimpiadas/competicion/{lugares,instancias}`, `PUT /olimpiadas/competicion/{lugares,instancias}/:catalogoId` |
| Equipos interdepartamentales | `GET/POST /olimpiadas/:id/equipos`, `PUT/DELETE /olimpiadas/equipos/:equipoId` |
| Categorías y mesas (lectura) | `GET /olimpiadas/:id/pruebas`, `GET /olimpiadas/publico/:id/pruebas` (admiten `disciplina_id`) |
| Categorías y mesas, administración y veedores | `POST /olimpiadas/:id/pruebas`, `PUT/DELETE /olimpiadas/pruebas/:pruebaId` (`?con_participantes=1` confirma eliminar una categoría con gente cargada) |
| Participantes, administración y veedores | `POST /olimpiadas/:id/pruebas/participantes` (uno o varios, hasta 200), `PUT/DELETE /olimpiadas/pruebas/participantes/:participanteId` |
| Ganadores de póker, administración y veedores | `PUT /olimpiadas/:id/disciplinas/:disciplinaId/podio` (`puestos: [1.º, 2.º, 3.º]`) |
| Ganadores de una categoría de pesca, administración y veedores | `PUT /olimpiadas/pruebas/:pruebaId/ganadores` (`ganadores: [{ participante_id, marca }, …]`, hasta tres; `null` = sin definir) |
| Día y hora de maratón, natación o pesca (y estado, en pesca), administración y veedores | `PUT /olimpiadas/:id/disciplinas/:disciplinaId/competencia` (`fecha`, `hora_inicio`, `estado`) |
| Ajustes de la competencia, sólo administración | `PUT /olimpiadas/:id/competicion/ajustes` (`veedores_carga_abierta`, `medallero_publicado`, `posiciones_publicas`, `medallero_division`) |
| Medallero, sólo administración | `PUT /olimpiadas/:id/medallero/puntos`, `PUT /olimpiadas/:id/medallero/:disciplinaId`, `POST /olimpiadas/:id/medallero/:disciplinaId/automatico`, `PUT /olimpiadas/medallas/:medallaId/puntos` |
| Escudos, sólo administración | `GET /olimpiadas/escudos`, `PUT /olimpiadas/escudos/departamentales/:id`, `PUT/DELETE /olimpiadas/escudos/interdepartamental` |
| Reglamento en PDF | `POST/DELETE /olimpiadas/:id/disciplinas/:disciplinaId/reglamento-archivo` |
| Videos | `GET/POST /olimpiadas/:id/videos`, `PUT /olimpiadas/videos/:videoId/partes/:n`, `POST /olimpiadas/videos/:videoId/{completar,poster}`, `PUT/DELETE /olimpiadas/videos/:videoId` |
| Veedor desde Mi AJB | `GET /olimpiadas/veedor/mi-acceso`, `POST /olimpiadas/veedor/ingresar` |
| Acceso de veedores invitados | `POST /olimpiadas/voluntarios/login`, `GET /olimpiadas/voluntarios/me` |
| Sesión de veedor | `POST /olimpiadas/voluntarios/sesion/{renovar,cerrar}` |
| Cuenta y recuperación | `PUT /olimpiadas/voluntarios/perfil`, `POST /olimpiadas/voluntarios/recuperacion/{solicitar,verificar,restablecer}` |
| Claves de acceso | `GET /olimpiadas/voluntarios/passkeys`, `DELETE /olimpiadas/voluntarios/passkeys/:id`, `POST /olimpiadas/voluntarios/passkeys/{registration,authentication}/{options,verify}` |
| Administración de veedores | `GET/POST /olimpiadas/:id/voluntarios`, `PUT /olimpiadas/:id/voluntarios/:voluntarioId`, `POST /olimpiadas/:id/voluntarios/enviar-bienvenida` |
| Vinculación de cuentas existentes | `GET /olimpiadas/:id/usuarios-disponibles?q=`, `POST /olimpiadas/:id/voluntarios/vincular` |
| Gafetes autorizados | `GET /olimpiadas/inscripciones/:id/gafete.pdf`, `GET /olimpiadas/:id/gafetes.pdf` |

Los listados de competición admiten `disciplina_id`; fixture y posiciones admiten `torneo_id`, y fixture también `lugar_id`. Los listados de fotos (el público y el de gestión) admiten `page`, `pageSize` (máximo 60) y cinco filtros, cada uno con una o varias opciones separadas por comas: `disciplinas`, `partidos`, `fechas`, `etiquetas` y `departamentales` (también en su forma de una sola opción: `disciplina_id`, `partido_id`, `fecha`, `etiqueta`, `departamental_id`). Dentro de un filtro alcanza con coincidir con una opción; entre filtros se cumplen todos. La respuesta trae en `filtros` las opciones que tienen fotos, con su cantidad.

Cada foto puede llevar varias departamentales (`olimpiada_foto.departamentales`, una lista JSON de ids), además de su disciplina, su partido, su día y sus etiquetas. Se cargan al subir (`departamentales` en el formulario, como lista JSON) y se corrigen de a una o en lote; el contexto de la galería (`GET /olimpiadas/:id/fotos/contexto`) devuelve las departamentales habilitadas para elegir. La columna la agrega `scripts/migrar-olimpiadas-fotos.js` (confirmación `OLIMPIADAS_FOTOS`).

Prensa gestiona las fotos y los videos de las ediciones que tiene asignadas: los sube, los corrige y también los elimina (`DELETE /olimpiadas/fotos/:id`, `POST /olimpiadas/fotos/eliminar-lote`, `DELETE /olimpiadas/videos/:id`). Cada baja queda en el historial con la cuenta que la hizo. Una subida de video en curso sólo la puede cancelar quien la empezó. Los campos publicados se proyectan explícitamente, sin exponer las filas completas de inscripción.

## Migración e importación

### Programa de Miramar 2026

Antes de desplegar la API que lee los bloques del programa, aplicar los cambios de esquema en cada entorno. El primer comando admite ediciones sin período de inscripción. El segundo agrega `bloque` en partidos y eventos. La opción `--solo-esquema` permite preparar una base de desarrollo conservando sus ediciones.

```powershell
node scripts/migrar-olimpiadas-inscripcion-opcional.js --target=develop --apply --confirm=OLIMPIADAS_INSCRIPCION_OPCIONAL
node scripts/importar-olimpiadas-miramar-2026.js --target=develop --apply --solo-esquema --confirm=CARGAR_MIRAMAR_2026
```

Para producción se usa `--target=production --allow-production` con la conexión TLS administrativa. El importador permite revisar el plan con `--check`. Después de preparar el esquema, `--apply --confirm=CARGAR_MIRAMAR_2026` crea la edición XXVII, carga la programación y archiva la edición Demo en la misma transacción. La marca en `ajb_schema_migration` conserva el estado previo de la Demo y evita que una nueva ejecución duplique datos o revierta ediciones posteriores.

El programa proviene de las hojas **Cronograma 2026** y **Observaciones** de `Cronograma_Olimpiadas_2026.xlsx`. Las referencias a un ganador o perdedor de un partido con letra se completan al cargar el resultado. Los casilleros ordenados como «4° Perdedor» quedan para resolución de la organización. La sección oculta «Observaciones de organización» conserva las 19 notas de la planilla. La numeración y las fechas coinciden con la [convocatoria de la AJB](https://ajb.org.ar/se-vienen-las-xxvii-olimpiadas-judiciales-de-la-ajb/).

### Migraciones anteriores

Ejecutar desde `BACKEND` con los entornos administrativos configurados. La cuenta de ejecución de la API no debe recibir permisos DDL. La operación consolidada utiliza un bloqueo de MySQL, respalda el catálogo previo en `output/olimpiadas-migracion`, crea el esquema faltante, otorga los permisos DML necesarios a las cuentas `miajb_runtime` existentes e importa datos de forma aditiva. Los logos se guardan localmente en `output/olimpiadas-legado` y se suben a S3; no se reemplaza un logo ya asignado.

```powershell
node scripts/migrar-olimpiadas-operacion.js --check --target=develop
node scripts/migrar-olimpiadas-operacion.js --apply --target=develop --confirm=APLICAR_OLIMPIADAS_OPERACION
node scripts/migrar-olimpiadas-operacion.js --check --target=production --allow-production
node scripts/migrar-olimpiadas-operacion.js --apply --target=production --allow-production --confirm=APLICAR_OLIMPIADAS_OPERACION
```

`--target=all` recorre ambos entornos y requiere `--allow-production`. Sin `--apply`, la operación es de consulta. La conexión de producción utiliza la configuración TLS y CA definida para ese entorno. El informe identifica logos sin correspondencia, departamentales sin logo en el origen, disciplinas duplicadas ya existentes, disciplinas/lugares agregados y filas del sitio anterior que no representan departamentales. No fusiona duplicados ni elimina datos.

Después de aplicar, repetir `--check`, ejecutar las pruebas y verificar la API con la cuenta de ejecución. Confirmar que una edición expresamente oculta devuelve 404 por su URL pública, que el índice público incluye las ediciones pasadas publicadas y que un veedor no puede leer otra disciplina ni escribir fuera de fechas.

Veedores, equipos interdepartamentales, clasificación automática, medallero ampliado y videos requieren `migrar-olimpiadas-veedores.js` (idempotente; agrega columnas y las tablas `olimpiada_equipo`, `olimpiada_equipo_departamental`, `olimpiada_puntos_puesto` y `olimpiada_video`, con sus permisos DML para `miajb_runtime`). Aplicarla con la cuenta administrativa **antes** de desplegar el código:

```powershell
node scripts/migrar-olimpiadas-veedores.js --check --target=develop
node scripts/migrar-olimpiadas-veedores.js --apply --target=develop --confirm=APLICAR_OLIMPIADAS_VEEDORES
node scripts/migrar-olimpiadas-veedores.js --apply --target=production --allow-production --confirm=APLICAR_OLIMPIADAS_VEEDORES
```

Sin `--target` usa las variables `DB_*` del entorno (así se corre en el servidor). La primera vez también asigna a cada disciplina su forma de cargar el resultado, marca las categorías que no son deporte y convierte los puestos compartidos ya cargados en equipos interdepartamentales.

Las disciplinas por categorías y mesas requieren `migrar-olimpiadas-pruebas.js` (idempotente; agrega `olimpiada_disciplina.formato_competencia`, las tablas `olimpiada_prueba` y `olimpiada_prueba_participante` con sus permisos DML para `miajb_runtime`, y lo que usa el medallero: cuatro columnas en `olimpiada_medalla` y su clave única `uq_oli_medalla_origen`, que reemplaza a `uq_oli_medalla`). La primera vez asigna el formato por el nombre de la disciplina: maratón y natación por tiempo, pesca y póker con los suyos. Se puede volver a correr sobre una base que ya tenía una versión anterior: agrega sólo lo que falta. La tercera tanda (25/11/2026) crea `olimpiada_prueba_ganador` y pasa a los participantes de pesca de la categoría al listado de la disciplina: quien había quedado cargado en dos categorías figura una sola vez (misma inscripción, o mismo nombre y departamental), y se quitan las medallas automáticas que venían de las tablas de piezas y peso. Conviene aplicarla antes de desplegar el código; si se despliega primero, todo sigue funcionando como antes hasta que se aplique (con sólo la primera versión aplicada, las categorías funcionan pero no pasan sus medallas al medallero; sin la tercera, en pesca no se pueden elegir ganadores):

```powershell
node scripts/migrar-olimpiadas-pruebas.js --check --target=develop
node scripts/migrar-olimpiadas-pruebas.js --apply --target=develop --confirm=APLICAR_OLIMPIADAS_PRUEBAS
node scripts/migrar-olimpiadas-pruebas.js --check --target=production --allow-production
node scripts/migrar-olimpiadas-pruebas.js --apply --target=production --allow-production --confirm=APLICAR_OLIMPIADAS_PRUEBAS
```

Para adoptar la publicación por defecto, ejecutar con la cuenta administrativa:

```powershell
node scripts/migrar-olimpiadas-publicacion.js --check --target=develop
node scripts/migrar-olimpiadas-publicacion.js --apply --target=develop --confirm=APLICAR_OLIMPIADAS_PUBLICACION
node scripts/migrar-olimpiadas-publicacion.js --check --target=production --allow-production
node scripts/migrar-olimpiadas-publicacion.js --apply --target=production --allow-production --confirm=APLICAR_OLIMPIADAS_PUBLICACION
node scripts/migrar-olimpiadas-publicacion.js --check --target=production --allow-production
```

Producción requiere `DB_SSL_MODE=verify-full` y `DB_SSL_CA_PATH` válido. El respaldo se guarda en `output/olimpiadas-publicacion`; no contiene inscripciones ni datos médicos. La publicación y su auditoría se confirman juntas en una transacción. El cambio del valor por defecto usa DDL fuera de esa transacción: ante un fallo se puede volver a ejecutar sin duplicar la publicación. La marca de `ajb_schema_migration` impide alterar ocultamientos posteriores. Para retirar una edición publicada se usa la configuración administrativa habitual; no se elimina esa marca.

La ampliación de acceso requiere además `migrar-olimpiadas-acceso-v2.js`, que agrega la vinculación con usuarios y las tablas de sesiones, recuperación, claves de acceso y desafíos. Aplicarla con una cuenta administrativa antes de desplegar el código y conceder permisos DML de esas tablas a `miajb_runtime`; luego verificar con la cuenta de ejecución. El ajuste del ícono de Tejo reutiliza la referencia S3 de Tejo dobles.

```powershell
node scripts/migrar-olimpiadas-acceso-v2.js --apply --target=develop --confirm=APLICAR_OLIMPIADAS_ACCESO_V2
node scripts/migrar-olimpiadas-acceso-v2.js --apply --target=production --allow-production --confirm=APLICAR_OLIMPIADAS_ACCESO_V2
node scripts/ajustar-icono-tejo.js --apply --target=all --allow-production
```

```powershell
node --test test/olimpiadas-competicion.test.js test/olimpiadas-pruebas.test.js test/olimpiadas-contenido.test.js test/olimpiadas-voluntarios.test.js test/olimpiadas-veedores.test.js test/olimpiadas-inscripciones.test.js test/olimpiadas-gafetes-autorizacion.test.js
```
