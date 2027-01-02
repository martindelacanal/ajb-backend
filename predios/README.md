# Predios — sistema local de los campings

Sistema de ventas, caja, stock, compras y afiliados de cada predio (Camping Miramar, y
más adelante el Parador de la Montaña). Corre en una notebook dentro de la red del
camping, funciona sin internet y se sincroniza con el sistema general.

## Piezas

| Carpeta | Qué es |
|---|---|
| `servidor.js` | Servidor HTTP local (API + pantallas). Node 22, **sin dependencias npm**. |
| `lanzador.js` | Supervisor: mantiene vivo el servidor, aplica actualizaciones y vuelve a la versión anterior si una nueva no arranca. En la notebook se copia como `arranque.js`. |
| `lib/esquema.js` | Definición única de las 26 tablas `predio_*`. Genera SQLite (notebook) y MySQL (réplica central). |
| `lib/api/` | La API del predio. **La misma** corre en la notebook (SQLite) y en el sistema general (MySQL, modo remoto). |
| `lib/listados.js` | Motor de listados: paginación, orden, filtros, buscador, CSV completo y CSV resumido. |
| `lib/agente.js` | Sincronización con el sistema general (subida de cambios, órdenes remotas, afiliados, actualizaciones, archivos para pendrive). |
| `public/` | Pantallas (HTML + CSS + JavaScript sin compilar, compatible con Chrome 80+ / Firefox 78+). |
| `windows/` | Instalador (`INSTALAR.bat` + `instalar.ps1`) y utilidades para la notebook y las PCs de caja. |

En el backend central: `api/routes/predios.js` (administración general, cuentas propias,
sincronización y pantalla remota) y `api/services/predios-central.js`. La migración del modelo
es `scripts/migrar-predios.js`; las sesiones de cuentas propias usan
`scripts/migrar-predios-acceso.js`. En el front Angular: `src/app/components/predios/`.

## Cómo se sincroniza

- **La notebook es la dueña de los datos.** Cada cambio en una tabla queda anotado por un
  disparador en `predio_outbox`. Con internet, el agente lo sube cada ~6 s (cada 2 s si alguien
  está mirando el predio a distancia) a `POST /api/predios-sync/push`, que lo aplica a la réplica
  MySQL (`predio_* ` con `predio_id`).
- **Cambios hechos a distancia** (Mi AJB → Predios → panel): las lecturas salen de la réplica; las
  escrituras se guardan como orden en `predio_comando`, la notebook las ejecuta con la misma lógica
  y devuelve el resultado (en segundos si está conectada; si no, quedan en cola).
- **«Vender» a distancia es una vista**: en Mi AJB, Administración y Supervisión (sólo sus bocas)
  abren «Vender», eligen una caja (`GET /ventas/puestos`) y ven lo mismo que quien cobra:
  productos con el precio y el stock de esa boca, alquileres por día y medios de pago; pueden
  armar una venta para ver el total. Los saldos de huéspedes («Saldo») los ve sólo quien ya
  gestiona reservas y estadías: a distancia nadie está cobrando. No se cobra: `POST /ventas` y el
  resto de las operaciones de caja siguen siendo de las PCs del camping. Las consultas que arman
  la pantalla dependen del puesto de quien cobra; a distancia reciben la caja elegida en
  `?vista_caja=<id>` y la API les presta un puesto de sólo lectura, sin turno
  (`prestarPuestoDeVista` en `lib/api/index.js`). El parámetro vale únicamente en las consultas
  marcadas con `vistaRemota` y en el camping se ignora.
- **Antes de instalar la notebook** el sistema general es el dueño (`predio.escritor = 'CENTRAL'`):
  lo que se cargue a distancia se escribe directo en la réplica. Al conectarse por primera vez, la
  notebook descarga todo y toma el control (`escritor = 'LOCAL'`).
- **Afiliados**: el sistema general manda los afiliados con reserva en los servicios del predio
  (`MIRAMAR_CAMPING`, `MIRAMAR_CABANAS`), sus estadías y las departamentales. Un afiliado cargado a
  mano se une solo con su ficha cuando coincide el DNI o el legajo.
- **Padrón de Miramar**. La notebook autorizada consulta el padrón de Mi AJB al conectarse
  y cada diez minutos. **Sistema → Sincronizar ahora** adelanta la consulta. En Sistema se ven
  la cantidad de legajos y la fecha de la copia instalada. Si cambia la versión, la notebook
  comprueba la cantidad de filas y la huella SHA-256 antes de reemplazar la copia local
  en `datos/padron-miramar-<id>.db`. Si se corta Internet, las búsquedas siguen usando la última
  descarga completa. El padrón se guarda aparte de las ventas y las cuentas. No incluye
  contraseñas ni datos de contacto y no da acceso al sistema del predio.
- **Administradores generales**: entran en el camping con DNI y contraseña de Mi AJB. La primera
  vez se valida contra el sistema general; después queda un hash local para entrar sin internet.
- **Administradores propios del predio**: también pueden entrar por el login de Mi AJB con su
  usuario y contraseña del camping. Se abre únicamente su predio. La cuenta debe estar activa,
  tener rol `ADMIN` y haber llegado a la réplica central mediante la sincronización. Si hay
  cuentas con las mismas credenciales en varios predios, el login pide elegir uno. Ver
  [Ingreso remoto de cuentas propias](docs/acceso-remoto.md), incluida la actualización necesaria
  para aplicar sus órdenes en el camping.
- **Sin internet por días**: en el camping, Sistema → *Exportar datos* (`.ajbpredio`) para subir en
  Mi AJB; y en Mi AJB, *Descargar paquete* (`.ajbpaquete`: afiliados, órdenes en cola y, opcional,
  la versión nueva) para cargar en el camping.
- **Actualizaciones**: la versión es `package.json` + huella del contenido. Cada deploy del backend
  publica la versión nueva; la notebook la busca cada 15 minutos (un respaldo HA, cada minuto),
  la instala en `app/versiones/<versión>/` y se reinicia sola. Si no arranca dos veces seguidas,
  el lanzador vuelve a la anterior. Desde Mi AJB → Predios se puede forzar la búsqueda.

## Firma de actualizaciones y paquetes

El sistema general firma con Ed25519 el código que publica y los paquetes para pendrive; la
notebook verifica con la `clave_publica` que trae su `config.json` (la pone el instalador) y
rechaza lo que no coincide. La clave privada está en el `.env` del EC2 como
`PREDIOS_FIRMA_PRIVADA` (PEM en base64). **No cambiarla**: las notebooks ya instaladas dejarían de
aceptar actualizaciones y habría que reinstalarlas. Sin la variable (desarrollo), se genera una en
`.cache/predios/firma-privada.pem`.

## Desarrollo

```sh
cd predios
node herramientas/semilla-local.js --base .local --productos   # base de prueba con bocas, cajas y productos
node servidor.js --base .local --puerto 8090                    # http://localhost:8090 (primer uso: crear admin)
node --test                                                     # recorrido completo de la API
```

Para probarlo vinculado al sistema general: descargar el instalador desde Mi AJB > Predios,
descomprimirlo, cambiar `servidor` en `config.json` y correr `node arranque.js`.

## Base central

```sh
node scripts/migrar-predios.js --check                       # qué falta
node scripts/migrar-predios.js                                # develop
DB_HOST=… DB_USER=admin DB_PASSWORD=… node scripts/migrar-predios.js --allow-production
```

La migración es idempotente: crea/completa las tablas, siembra MIRAMAR (14 bocas, 6 cajas) y
otorga DML a `miajb_runtime` en cada host que tenga. Si se agregan columnas a `lib/esquema.js`,
volver a correrla en las dos bases (la notebook se actualiza sola al arrancar).

Para habilitar el ingreso de administradores propios desde Mi AJB, aplicar además la migración
de sesiones **sólo en las bases centrales**, antes de publicar el acceso:

```sh
node scripts/migrar-predios-acceso.js --check --target=develop
node scripts/migrar-predios-acceso.js --apply --target=develop
# Producción: usa su bloque del .env y exige TLS verify-full.
node scripts/migrar-predios-acceso.js --apply --target=production --allow-production
```

Esta migración crea `predio_acceso_sesion` y concede DML sobre esa tabla a `miajb_runtime`.
Conserva las cuentas existentes y el esquema de las notebooks; no crea usuarios generales.

## Catálogo del sistema anterior

El catálogo de AJBGestion (Access) se pasa en tres pasos:

```sh
# 1. Exportar (Windows; se relanza solo en PowerShell de 32 bits por el driver de Access)
powershell -ExecutionPolicy Bypass -File predios/herramientas/sistema-anterior/exportar-access.ps1 -Mdb "…\Data.mdb" -Clave "…" -Salida C:\temp\access -Desde 2024-12-01
# 2. Convertir: productos usados desde esa fecha o con precio vigente (nunca los «VIEJO - …»),
#    proveedores con compras desde esa fecha
node predios/herramientas/sistema-anterior/convertir.js --entrada C:\temp\access --salida catalogo.json --desde 2024-12-01
# 3. Importar (sin --aplicar sólo simula). Antes de instalar la notebook, en el sistema general:
node scripts/importar-catalogo-predio.js --predio MIRAMAR --archivo catalogo.json --aplicar [--allow-production]
#    Con la notebook instalada, en la notebook:
node predios/herramientas/importar-catalogo.js --base C:\AJB-Predio --archivo catalogo.json --aplicar
```

Lo importado queda con `creado_por = "Sistema anterior (importación)"` (filtro «Origen» de las
tablas de productos y proveedores) y el último precio conocido en el historial de precios. Lo que
ya existe (mismo nombre, código o CUIT) se saltea, así que se puede volver a correr. Los productos
sin precio de venta no se pueden vender hasta que el administrador lo cargue.

**Eliminar**: en Gestión se eligen filas (o «todos los que coinciden» con el filtro) y se eliminan;
también desde la ficha. Lo que nunca se usó se borra del todo; lo que tiene ventas, compras,
solicitudes, bajas o movimientos se da de baja para no romper el historial (`lib/api/eliminar.js`).

### Inventario inicial de Miramar desde el 1 de diciembre de 2026

El corte de temporada se calcula con los movimientos de AJBGestion. El catálogo anterior por sí solo
no informa el stock. Trabajar con una copia de la base vigente, confirmar la hora del último movimiento
y acordar que la carga continúe sólo en el nuevo sistema. Guardar los archivos de trabajo fuera de Git.

1. Conciliar las entradas de Almacén, las salidas y los traspasos confirmados desde el 1 de diciembre.
   Excluir el arrastre previo, las anulaciones y lo pendiente. Cada traspaso descuenta del origen y suma
   al destino una sola vez. Revisar las cantidades por separado en kilos y unidades.
   Si el predio incluye una recepción confirmada que no tiene compra dentro del período, identificar
   sólo la parte sin cobertura como `RECIBO_SIN_COMPRA` con `pedido`, `fecha_despacho` y fecha de
   recepción. Ambos días deben pertenecer al corte. Acreditar esa cantidad sólo al destino y
   controlar que la misma parte del pedido no entre también como traspaso.
2. Preparar el JSON de inventario con las fichas y los movimientos necesarios. El ejemplo completo
   está en `test/inventario-ajbgestion.test.js`. Usar códigos como texto, referencias únicas por renglón,
   fecha y hora argentina y unidades explícitas (`UN`, `G` o `KG`). La unidad de la ficha se aplica a
   sus precios. La unidad del movimiento se aplica a su cantidad. Omitir datos personales y de caja.
   Si cambió el nombre, el destino o la unidad de una ficha ya importada, verificar primero el
   artículo y su presentación. Sólo si sigue siendo el mismo, incluir en `ficha_previa` los valores
   exactos de `id`, `codigo`, `nombre`, `destino` y `unidad` (`UN` o `KG`) de la ficha del sistema nuevo.
   Deben coincidir el código y esos cinco campos. Se rechazan fichas con actividad local. Para pasar
   a kilos indicar gramos en el origen y verificar que el mínimo esté en cero.
   Usar `corregir_escala: true` sólo para una edición de prueba anterior al corte que dividió por mil
   el costo y el precio de un artículo por unidad. El historial debe acreditar ambos importes.
3. Desde el directorio del backend publicado, simular y cotejar el resultado con el detalle del sistema
   anterior y con la notebook. Si hay diferencias de códigos, unidades, saldos o traspasos, resolverlas
   antes de aplicar. Guardar y verificar una copia de seguridad de la base local.

```sh
node scripts/importar-inventario-ajbgestion.js --archivo inventario.json --allow-production
node scripts/importar-inventario-ajbgestion.js --archivo inventario.json --allow-production --aplicar REVISION
```

El primer comando sólo lee. En el segundo, reemplazar `REVISION` por la revisión completa de la
simulación. Se puede usar `--archivo -` para leer de la entrada estándar. El campo `orden` indica que
Mi AJB encoló el pedido firmado. La autorización dura 15 minutos y sólo sirve en la instalación
titular con la notebook como único servidor con escritura y el regreso automático desactivado.

La notebook vuelve a conciliar todo dentro de una transacción. Registra el saldo neto de cada
producto en cada boca como alta inicial, sin recrear ventas ni modificar cajas, usuarios o alquileres.
El comprobante en la auditoría impide aplicar otro inventario sobre el mismo período. Verificar
la orden en estado `OK`, comparar cada saldo local con la réplica y confirmar que la sincronización
quedó sin pendientes antes de avisar al predio.

### Despachos de AJBGestion sin recepción

Después del inventario, usar el **mismo archivo** y la lista explícita de pedidos autorizados.
Agregar `--despachar-pendientes NUMERO1,NUMERO2` a los dos comandos anteriores. Primero revisar
los renglones, las unidades y la boca de cada pedido. Usar la revisión de esa simulación al
aplicar. Esta etapa acepta sólo pedidos en unidades de Almacén a Comedor y Proveeduría.
Verifica el alta original por producto y código, los saldos y las posibles solicitudes duplicadas.
Si un pedido no se puede despachar completo, se revierte el conjunto.

Cada pedido conserva su número en Observaciones. El resultado incluye el lote nuevo y las
solicitudes por producto. Verificar en la notebook y la réplica que se descontó una vez del
origen y que los renglones esperan la confirmación de la boca. Repetir la misma orden devuelve
el comprobante guardado. Las facturas históricas se tratan por separado.

### Comprobantes de compras de AJBGestion

En Miramar, **Compras → Sistema anterior** permite a Administración y a quienes
atienden Almacén buscar por número, proveedor, factura o remito, consultar e
imprimir el comprobante original. El filtro de fechas usa la fecha de carga.
Los renglones conservan las unidades del sistema anterior y las anulaciones.
El detalle es de solo lectura y no modifica existencias, precios, caja ni estadísticas
de compras nuevas.

Para el corte del 1/12/2026, usar una copia de Access en modo de lectura. Preparar
un JSON privado con `cabeceras` de COMPRAS_HEADER desde esa fecha por FECHA_CARGA
y `renglones` de COMPRAS_DETALLE por ID_EMPRESA y CODIGO. Conservar números como
texto y fechas ISO locales. El ejemplo está en `test/compras-ajbgestion.test.js`.
Verificar cantidades, importes y correspondencia con la copia del inventario antes de aplicar.

```sh
node scripts/importar-inventario-ajbgestion.js --compras --archivo compras.json --allow-production
node scripts/importar-inventario-ajbgestion.js --compras --archivo compras.json --allow-production --aplicar REVISION
```

Se utiliza la misma firma y la misma comprobación de servidor único que para el
inventario. La notebook archiva cada documento en una clave interna replicada
`ajbgestion.compra.EMPRESA/CODIGO` excluida de la configuración pública. Repetir
la importación omite comprobantes idénticos y rechaza datos contradictorios.
Comprobar el acuse de la orden y comparar cantidades y huellas con la réplica.

### Comprobantes de noviembre de 2026

El primer complemento de Miramar incorpora los cinco comprobantes del 4 y 5 de noviembre
que se cargaron en AJBGestion el 10 de noviembre. Se consultan por proveedor en
**Compras → Sistema anterior**. Si se filtra por fecha de carga, incluir el día 10.
El corte general de diciembre sigue vigente.

El segundo lote incorpora las facturas 3706 y 3717 y los remitos 3720, 3757 y 3761
de Torres y Liva y Papelera Miramar. Se buscan por número anterior o proveedor.
La factura 3706 conserva su emisión de julio y su carga del 12 de noviembre.
El remito 3767 se cargó el 1 de diciembre y debe coincidir con el ya archivado.
Para ver los seis juntos por fecha de carga, incluir desde el 12/11 hasta el 01/12.

Este lote requiere el recibo del primero, que ya distribuyó las esponjas. Del envío
7217 a Eventos sólo queda por descontar la parte sin cubrir en diciembre. Las ventas
de Confitería consumen como máximo la cantidad recibida hasta cada fecha. Los dos
renglones de la misma bolsa mantienen sus precios en la 3717 y se suman en stock.
Las presentaciones por unidad, bulto o kilo se actualizan sólo en fichas importadas
sin uso local. La auditoría separa unidades y kilos, con un recibo por lote.

Cada archivo privado reúne el inventario original, las cabeceras y los renglones,
las fichas cotejadas, las entregas confirmadas y las altas manuales identificadas.
La central y la notebook comprueban su huella. Usar el respaldo y los controles
del inventario inicial. Simular con el siguiente comando en el backend publicado.

```sh
node scripts/importar-inventario-ajbgestion.js --completar-noviembre --archivo complemento.json --allow-production
```

Si figura aplicado, conservar el recibo de auditoría. Para la primera ejecución,
cotejar cada cantidad por boca y agregar `--aplicar REVISION` a la simulación.
La orden firmada archiva los comprobantes y suma sólo lo pendiente en una transacción.
Conserva las recepciones ya acreditadas, las altas manuales y las salidas cubiertas
por otras compras. Las entregas a Eventos se descuentan de Almacén sin sumar stock
en Eventos. No se vuelven a despachar los pedidos. Verificar el acuse, los saldos
y los comprobantes en la notebook y en la réplica.

### Recuento de Almacén del 30 de diciembre de 2026

AJBGestion registró 100 unidades de cada una de estas bebidas de la compra 3803
en el pedido 7287 a Eventos. El corte descontó lo que quedaba en Almacén después
de los envíos a Proveeduría. Supervisión confirmó ese remanente en dos recuentos.

| Producto de 500 ml | Compra | Envío a Proveeduría | Enviadas | Recuento en Almacén |
| --- | ---: | ---: | ---: | ---: |
| Coca-Cola | 120 | 7291 | 24 | 96 |
| Coca-Cola Zero | 120 | 7291 | 24 | 96 |
| Fanta | 72 | 7292 | 24 | 48 |

Para conciliar, usar el inventario original de diciembre, sin editar las salidas.
Verificar el respaldo y simular desde el backend publicado.

```sh
node scripts/importar-inventario-ajbgestion.js --conciliar-7287 --envio-proveeduria 7291 --archivo inventario.json --allow-production
node scripts/importar-inventario-ajbgestion.js --conciliar-7287 --envio-proveeduria 7292 --archivo inventario.json --allow-production
```

Cada envío tiene su propia revisión y su propio recibo. Omitir `--envio-proveeduria`
conserva el comportamiento original del 7291. Si ya figura aplicado, se devuelve
su recibo aunque haya habido despachos posteriores. En la primera ejecución,
comprobar las diferencias de ese envío y agregar `--aplicar REVISION`.
La notebook valida el corte, el comprobante, las fichas, las altas de Proveeduría
y los movimientos de Almacén. Registra el recuento en una transacción y conserva
las compras, los envíos y los demás productos del pedido. Verificar la orden,
el disponible para enviar y la réplica.

## Ingreso y red local

- El ingreso es igual al de Mi AJB. Las fotos salen de la galería del login del sistema general
  (`GET {servidor}/login/imagenes`). La notebook las baja al arrancar y cada 6 horas a
  `datos/galeria/` y las sirve en `/api/login/imagenes`, así se ven aunque no haya internet.
  Sin fotos, se ve el logo.
- **Nombre en la red**: Sistema → «Cambiar el nombre en la red» renombra la notebook
  (`Rename-Computer`, corre como SYSTEM) y abre UDP 137/5353/5355 en el firewall.
  Las PCs entran con `http://nombre:puerto`, que Windows resuelve solo por NetBIOS/LLMNR.
  El nombre nuevo se aplica al reiniciar, y desde la misma pantalla se puede reiniciar la notebook.
- La contraseña creada o restablecida por administración se reemplaza al ingresar.
  La nueva clave debe tener entre 6 y 128 caracteres. Se rechazan las secuencias,
  las repeticiones simples y el nombre del usuario.
- Desde el quinto intento de contraseña incorrecta se avisa al dueño de la cuenta,
  cualquiera sea su rol. Se informa la cantidad, los horarios, la IP, el dispositivo
  y la última boca/caja registrada. El décimo fallo bloquea la cuenta y la PC durante
  15 minutos completos; el bloqueo se conserva al reiniciar el servidor.
- El navegador y el servidor recuerdan el último puesto de cada PC aun después de
  cerrar sesión. Ese dato identifica el origen de los avisos; no otorga permisos.
- La campana muestra avisos privados de acceso y, a los administradores, los de stock.
  Los avisos se guardan sin internet y se replican; las cuentas de Mi AJB reciben los
  suyos en el sistema general. Marcar un aviso leído no lo borra para los demás.

## Lectores de códigos y stock en ventas

- En **Gestión → Productos y stock general**, al escanear con un lector que envía Enter
  se abre la ficha si hay una única coincidencia exacta y activa.
  En Miramar también se reconocen lecturas numéricas con Tab o sin tecla final,
  incluso con el cursor fuera del buscador. También podés pegar el código en el
  buscador o escribirlo y pulsar Enter. Para filtrar a mano, escribí sin pulsar Enter.
  Los códigos dudosos quedan en el listado para revisarlos.
  En las otras solapas de Gestión de Miramar, escaneá con el cursor fuera de sus
  campos de búsqueda. En la ficha, **Compras** muestra el historial de ese artículo.
  Cerrá la ficha para leer otro artículo. Dentro de la ficha se puede escanear en
  **Código de barras** y en **Insumo base**.
- En **Gestión → Productos y stock general**, Administración y Supervisión pueden
  crear productos y editar la ficha con un clic en la fila o con Enter. El costo,
  el margen y el precio general son comunes al predio. Supervisión ve el stock,
  los precios y márgenes por boca solo para sus bocas asignadas. Con Almacén
  asignado también puede ajustar su cantidad y crear productos al cargar compras.
  La eliminación de productos sigue reservada a Administración.
- En Miramar, algunas fichas de AJBGestion tienen el código sin el último dígito.
  Al leer el GTIN completo (8, 12, 13 o 14 cifras), se valida el verificador y se
  busca primero el código literal. Se respeta la configuración de la balanza.
  Si queda una única ficha importada activa con todas las cifras salvo el verificador,
  sin cambios de código registrados, se la reconoce en ventas, compras, pedidos
  y los listados de productos y stock. Se conserva el código guardado.
  Si ese código también es un GTIN válido, Enter abre el cotejo del envase y
  se necesita confirmación. En el campo de DNI, un EAN-8 que sólo coincide
  por esta regla sigue siendo un documento.
- El lector + Enter carga automáticamente sólo un código exacto y único. Un código
  próximo se muestra como sugerencia y exige elegir el producto explícitamente.
  El diálogo permite cotejar nombre, presentación y códigos y elegir «Corregir y usar
  producto» o «Continuar sin modificar»; cerrarlo cancela la selección.
- En Vender no importa dónde haya quedado el cursor. El lector «escribe» el código y Enter; la
  pantalla lo reconoce por la velocidad (`P.lectorCodigos`), carga el producto y devuelve el campo
  a lo que tenía. Una lectura nunca cobra ni contesta una ventana: si hay otra abierta, avisa que
  el producto no se cargó. Con «Venta N° … registrada» a la vista empieza la venta siguiente, y en
  «¿Cuánto pesa?» la etiqueta de la balanza completa el peso. En DNI, legajo, código de pago o nota
  sólo se toma como producto un código completo del catálogo o de 12 a 14 números. En «Pedir
  productos» y en Compras, leer el siguiente agrega el anterior con la cantidad que tenía escrita.
- La corrección valida el dígito de control de los GTIN, impide duplicados y rechaza
  códigos que hayan cambiado mientras se revisaban. Queda auditada y se sincroniza.
  El mismo selector se usa en compras y movimientos de stock. Administración y
  Supervisión pueden corregir el código sin elegir boca ni caja, igual que al editar
  la ficha en Gestión. Para un cajero se exige un puesto activo y asignado y se
  excluyen los productos de uso interno.
- No se completan códigos sólo por longitud: un código de 12 dígitos puede ser un UPC
  válido o un EAN truncado, y un código corto puede ser interno. Para reparaciones ya
  verificadas, la orden de sistema `CORREGIR_CODIGOS_VERIFICADOS` recibe `productos`
  con `producto_id`, `nombre_esperado`, `codigo_anterior` y `codigo_nuevo`; valida todo
  antes de aplicar y admite repetición. Primero actualizar la notebook, luego encolar
  la reparación: las versiones anteriores no conocen esta orden.
- En Gestión de Miramar, una lectura con verificador inválido puede ofrecer
  **Revisar producto** si el código sin el último dígito corresponde a una sola
  ficha importada activa sin cambios de código. La sugerencia queda fuera de
  las ventas automáticas, exportaciones y selecciones masivas. Si se cotejaron
  el producto y los 13 dígitos impresos en el envase, la orden anterior permite
  enviar esa única ficha con `literal_confirmado: true`. Vuelve a verificarla y
  guarda el identificador tal cual como código interno, sin calcular otro dígito.
- Los campos numéricos bloquean las letras al escribir y rechazan el pegado de
  texto mezclado con cifras. Los códigos internos y los buscadores admiten letras.
- La lista de ventas ofrece productos activos con precio de venta y stock positivo en la boca elegida,
  salvo las excepciones de stock indicadas a continuación. Al escanear el código exacto
  de un producto que quedó fuera del desplegable, la caja indica si le falta precio o stock.
  «¿No aparece el producto?» permite buscar también los agotados y los que no tienen precio.
  Si falta un producto, se puede enviar al administrador el texto de la búsqueda. Se exceptúan del control de
  stock los alquileres por día en bocas habilitadas y la venta compuesta en Miramar.
  Si el stock disponible resulta insuficiente, la caja mantiene el carrito pendiente y
  permite avisar al administrador. El cobro se habilita al corregir cantidades o reponer stock.
  Para vender porciones, en la ficha de la venta compuesta se puede elegir un insumo
  base e indicar cuántas porciones rinde cada unidad. Distintos tamaños pueden compartir
  el mismo paquete. Caja registra las porciones vendidas y el consumo estimado del insumo
  en los movimientos de la boca. Sin insumo configurado descuenta stock propio.
- En **Miramar**, la lista de **Vender**, el lector, la consulta de faltantes y el cobro
  exigen que la mercadería haya ingresado en esa boca. También se aplica a la vista remota.
  El envío cuenta al confirmar la recepción. Un traspaso directo ingresa en el momento.
  También cuentan el saldo positivo y las entradas por inventario inicial, alta, compra o ajuste.
  Una venta anterior sin ingreso, su anulación y los despachos pendientes no habilitan el producto.
  Para las porciones cuenta el ingreso del insumo. Los alquileres por día siguen disponibles en las
  bocas habilitadas. Compras, pedidos y Gestión mantienen el acceso al catálogo general.
- Después del primer ingreso, cada producto de **Venta compuesta** con precio en Miramar
  muestra «Admite stock negativo» en **Vender**. Se puede cobrar por unidad, por kilo o por
  porción aunque el saldo esté en cero o en negativo. Si la boca recibió una milanesa y
  vende cinco, queda en −4. Si el café tiene receta, se descuenta el consumo estimado
  del insumo activo aunque supere el rendimiento previsto. Al anular se devuelve
  exactamente lo descontado. El cajero puede seguir vendiendo sin pedir nuevos envíos.
  La venta directa y los envíos físicos desde Almacén siguen exigiendo existencias.
- **Tickets por boca en Miramar**. Desde el 1 de enero de 2027 a las 00:00 de Argentina,
  cada boca empieza en 1. Las cajas de una misma boca comparten la numeración, que continúa
  al cambiar de turno, cerrar la caja o cambiar de año. Las anulaciones conservan el número.
  Una reimpresión o un reintento del mismo cobro tampoco consume uno nuevo.
  En **Estadísticas → Ventas → Filtros**, elegí **Boca** y escribí el **N° de ticket**
  con o sin ceros. También podés buscar `#123` en Ventas o `ticket 123` en Movimientos.
  En Caja, `#123` sigue buscando el número de movimiento.
  Los tickets anteriores conservan su número original. Si hay coincidencias entre ambas
  series, usá la fecha del papel para elegir la venta.
  La venta y su número se guardan juntos. La clave interna `ticket.<boca>.<id de venta>`
  de `predio_recepcion_recibo` incluye el ID con diez dígitos y guarda el número impreso
  en `respuesta`. La réplica y los respaldos conservan esa asociación. Los pagos, los
  cierres, el stock y las autorizaciones siguen vinculados por el ID general de venta.
- Cada caja conserva su opción «Imprimir comanda». El ticket del cliente y la copia
  completa marcada COMANDA se imprimen en un único trabajo. En los rollos de 32 y 40
  columnas, cada comprobante deja ocho renglones antes de la guía de corte. El talón y
  la comanda empiezan con otros cinco. Un punto en el margen de cada renglón mantiene
  el avance en impresoras de texto que omiten las líneas vacías.
  La opción se sincroniza y no afecta a las demás cajas.
- Cada caja tiene un responsable hasta el cierre. Si se interrumpe la conexión o cierra
  sesión, al volver a ingresar recupera su turno. El panel de cajas muestra quién atiende.
  Un turno que cruza la medianoche conserva su apertura y se cierra a la hora real.
- En **todas las bocas de Miramar**, el cajero elige **Terminar turno** (`POST /caja/fin-turno`).
  Quedan registrados el horario y la persona que atendió. El puesto queda libre, con la
  misma caja abierta. Las ventas, el fondo de cambio y los movimientos siguen acumulándose
  aunque cambie el cajero o pase la medianoche.
- **Cerrar caja** en Miramar corresponde a Administración y Supervisión en sus bocas,
  también a distancia. Contá y retirá todo el efectivo, incluido el cambio. El sobrante o
  faltante queda en el cierre definitivo. La siguiente apertura empieza en cero en todos
  los medios de pago y permite declarar un nuevo fondo de cambio.
- **Informe de cierre**. Al cerrar se imprimen el ticket y el documento A4. Para obtener
  otra copia, en **Caja → Cierres de caja** abrí el número y elegí **Imprimir informe completo**.
  Incluye turnos, ventas por ticket, pagos combinados, anulaciones, totales por medio de
  pago, ingresos y egresos, diferencias, retiros y saldo final. El QR forma parte de Pago
  electrónico. Planilla, orden de compra y Descuento Turismo se muestran por separado.
  Si la versión anterior hizo cierres de cajero o relevo desde el último cierre de gestión,
  el informe los identifica y reúne sus ventas. Cada arqueo conserva sus importes originales.
  El listado y el CSV muestran cada corte por separado para poder sumarlos una sola vez.
- En el **Parador** también puede cerrar quien atiende la caja. Se declara cuánto queda
  para el próximo turno y se retira el resto. El cajero **cuenta a ciegas**. Puede
  controlar los cobros por QR, planilla y los demás
  medios sin efectivo, incluso la parte correspondiente de cada pago combinado, y repasa
  los importes antes de confirmar. El efectivo esperado y la diferencia no se le muestran
  en ningún lado: los ve Administración, que recibe un aviso por cada cierre de un cajero
  (`CIERRE_CAJA`) con lo contado y la diferencia. En «Mi caja» y «Mis ventas» el cajero
  puede revisar las operaciones individuales sin ver el saldo acumulado ni el total vendido.
- **Anular un cierre y hacerlo de nuevo** (`POST /caja/cierres/:id/anular`): lo hacen
  Administración y Supervisión desde Caja → Cierres de caja → elegir el cierre, indicando el
  motivo. El anulado queda como si no se hubiera hecho. Las ventas no se tocan ni se vuelven
  a cargar. Hay dos maneras:
  - **Anular y hacer de nuevo** (`modo: "CONTAR"`): se vuelve a contar el efectivo ahí mismo
    y queda otro cierre en su lugar, con otro número y con el turno, la fecha y las ventas
    del anulado. Si la caja siguió trabajando o se registró la apertura siguiente, se
    conserva el cambio que recibió ese turno. Si entretanto cambió lo que se puede
    retirar, la pantalla pide revisar los importes antes de guardar.
  - **Volver a abrir la caja** (`modo: "REABRIR"`): la caja vuelve a estar como antes de
    cerrarla, con sus ventas, su efectivo y el turno de quien la atendía. Sirve si se cerró
    antes de tiempo o falta anular una venta. Las ventas, movimientos, aperturas o cierres
    posteriores impiden reabrirla (409 `CAJA_CON_ACTIVIDAD`). Sólo puede haber un cierre
    por rehacer en cada caja. Al cerrar otra vez se comprueba que el número pendiente
    (`por_rehacer_id`) siga siendo el que se mostró en pantalla.
  - El nuevo guarda a cuál reemplaza y qué lugar ocupa al principio de `efectivo_detalle`
    (`{"reemplaza":25,"lugar":25,…}`): aunque su número sea mayor, sigue estando antes que los
    cierres que vinieron después. Ese orden está en `lib/cierres.js`: una consulta que
    necesite el último cierre o el anterior tiene que usarlo en vez de ordenar por número.
  - Cada movimiento tiene su propio número. En **Movimientos de caja**, escribí `#46`
    o `N° 46` para encontrar un movimiento y tocá su número de cierre para ver el detalle.
    Todos los movimientos de un mismo cierre comparten el número de cierre. Si el cobro en
    efectivo y su anulación se compensan, el detalle y el ticket de Administración muestran
    los dos números de movimiento y el de la venta. El cierre sigue vigente.
  - El retiro y la diferencia de un cierre anulado se compensan. Se conservan en el
    historial, accesible con «Anulado» o «De cierres anulados». En **Cierres de caja**,
    buscar el número de un cierre muestra sus reemplazos hasta el vigente. Si aún falta
    cerrar, el detalle y el ticket indican cuál está pendiente. Tanto el ticket nuevo como
    la hoja de ventas de Recepción identifican el cierre al que reemplazan.
  - Antes de rehacer o reabrir, se comprueban los ingresos y egresos del turno, la
    diferencia y el retiro. Si los importes no concuerdan, se revierte la operación
    completa (409 `CIERRE_INCONSISTENTE`).
  - Los cierres que la versión anterior corregía con el mismo número figuran como
    «Corregido». Siguen cerrados, aunque dos ajustes de efectivo se compensen entre sí.
    En los temporales, esas correcciones cambiaban sólo lo recibido por Administración.
    El detalle distingue el efectivo esperado, lo que declaró el cajero y lo que recibió
    Administración. Antes de rehacer el cierre, verificá cuánto se contó en ese turno,
    incluido el cambio. Sólo hace falta rehacerlo si la declaración fue incorrecta.
  - Capacidad remota `cierre-anular-v1`: desde Mi AJB, la orden espera a que la notebook la
    tenga.
- Hasta diciembre de 2026 el cajero hacía un cierre temporal, con el efectivo en dos bolsas.
  Los que quedaron sin completar aparecen en Caja, en «Cierres anteriores por completar»: se
  anota el efectivo recibido (`POST /caja/cierres/:id/definitivo`) y no tocan la caja actual.
- Los retiros del día se descuentan primero de la recaudación.
- En Usuarios se delega «Anular tickets». El permiso histórico «Cerrar caja» ya no se usa.
- El saldo de apertura fija el **fondo de cambio** del período abierto (lo que quedó del
  último cierre + aperturas cargadas). En Miramar, después del cierre definitivo el fondo
  queda en cero. El administrador puede cargar otro saldo, también a distancia,
  y al cajero le aparece enseguida para confirmarlo.
- Un turno sin ventas ni movimientos de caja se libera al salir o al cambiar de caja,
  sin cierre (queda auditado «Turno sin movimientos liberado»).
- Sin permiso de anulación, el cajero solicita anular el ticket e indica el motivo.
  El administrador puede abrir la solicitud desde la campana o filtrar las ventas
  pendientes de anulación. La confirmación revierte el movimiento de la venta y toma el
  motivo del pedido, sin volver a escribirlo. Al cajero que la pidió le llega la respuesta
  en la pantalla donde esté, con el efectivo que tiene que devolver (`mis_permisos` de
  `GET /avisos`, últimas 2 horas).
- «Cobrar de nuevo», en el detalle de una venta anulada, vuelve a poner sus productos, el
  cliente y la nota en «Vender» para elegir otra forma de pago. Aparece si estás trabajando
  en la caja de esa venta y hasta 12 horas después de anularla (más tarde lo normal es que ya
  se haya cobrado bien). Es una venta nueva: verifica precio y stock al cobrar.
- En Caja, elegir «Movimientos de caja» o «Cierres de caja» lleva la pantalla hasta esa lista.
- Al editar una reserva, «Guardar cambios» la guarda en un paso si el importe no cambia. Si
  cambia el precio, las personas o el fin de la estadía, primero muestra el importe para
  confirmarlo. Las reservas nuevas y las salidas siempre lo muestran.
- En Productos y stock, «Sumar stock» registra unidades recibidas por donación o
  ajuste de recuento. El historial conserva boca, motivo, cantidad y responsable.
  Mi AJB envía a sus administradores el recuento mensual de ajustes por predio.
- En los perecederos con stock y fecha de caducidad, el personal recibe el aviso
  con la anticipación configurada en el producto (7 días por defecto). A los
  administradores de Mi AJB se les avisa con un mes calendario de anticipación.

## Recepción como boca de venta, tomar una caja abierta y sesiones simultáneas

Para cobrar en la Recepción sin pasar por reservas, ingresos ni salidas.

En **Recepción de Miramar** cada venta identifica a la persona.

1. En **Vender**, escribí el DNI o legajo (F4) y presioná Enter. Si hay varias
   coincidencias, elegí la correcta. Si no figura en el padrón, revisá el tipo de
   identificación y completá nombre y apellido. Queda en la venta y en sus copias,
   sin crear una ficha. Al cobrar con **Saldo** se usan los datos del huésped elegido.
2. Para **Descuento por planilla**, la ficha sólo completa los datos del ticket.
   Si la persona no figura, elegí **Cargar nombre y apellido**. Verificá el
   DNI o legajo y completá la planilla a mano por el importe que corresponda.
   El ticket es el comprobante de la venta. Indica el medio de pago y, si
   son dos, el importe de cada uno. La autorización y la firma van en la
   planilla aparte. La venta se registra aun si la persona tiene cupo cero
   o no tiene habilitadas las órdenes de compra. Si se combina con **Saldo**, se identifica al huésped
   elegido y sólo la parte de saldo se debita de su estadía.
3. Elegí **Descuento Turismo** por lo que la persona ya pagó en otra
   departamental. Ese importe no ingresa en efectivo, no consume cupo y
   queda fuera de las planillas de Recepción. Si pagó allí sólo una parte,
   dividí el cobro y elegí el otro medio para el resto.
4. Al cobrar o reimprimir salen juntos el **original para Recepción** y el
   **duplicado para la persona**. En **Gestión → Bocas y cajas → caja de Recepción
   → Papel del ticket** elegí A5 (predeterminado, un ejemplar por hoja) o A4
   (ambos en una hoja si entran). Usá el mismo papel en la impresora e impresión
   a una cara. La comanda de preparación, si se activa, es adicional.

Además del informe de cierre, Administración y Supervisión de esa boca pueden
consultar el listado en **Caja → Ventas de Recepción**. **Turno actual** muestra
las ventas de la caja elegida desde su último cierre, por medio de pago. Para ver
varios turnos y cajas juntos, en **Historial por fecha** elegí **Desde** y
**Hasta** (ambas fechas incluidas) o usá **Hoy**, **Este mes** o **Mes anterior**.
**Ver resumen** muestra los totales en pantalla. **Imprimir listado** permite
controlar los tickets en papel. La consulta no cierra la caja ni modifica saldos.

Cada renglón identifica el ticket interno, la fecha, la persona y el medio
de pago. Los importes se separan en **Efectivo**, **Pago electrónico** (QR,
transferencias, débito y crédito), **Otros** (Descuento Turismo, descuento
por planilla y saldo de estadía) y **Total**. Los pagos combinados se
desglosan en el mismo renglón. Las anuladas figuran en cero. El total
corresponde a las ventas de la boca y excluye los ajustes de caja y los
recibos de Reservas y estadías.

Para preparar la liquidación de estas planillas, Administración puede
elegir el período en **Estadísticas → Ventas** y filtrar por **Comprador →
Planilla de Recepción**. El CSV incluye DNI o legajo y el importe por
planilla, incluso en ventas mixtas. Las anuladas aportan cero a esa columna.
También se incluyen las planillas de Recepción emitidas con ficha antes de
este cambio que aún no se habían liquidado en **Gestión → Afiliados**.

Para cotejar lo pagado en otras departamentales, en **Estadísticas → Ventas**
filtrá por **Forma de pago → Descuento Turismo**. La columna **Descuento Turismo**
en pantalla y en los CSV suma sólo esa parte de cada venta, incluso en pagos
combinados. Las anuladas quedan en cero en esa columna.

En **Gestión → Afiliados** de Miramar, quitá los filtros y escribí el legajo
completo, el DNI o tres letras del apellido. El padrón de Mi AJB incluye a
empleados y personas sin afiliación, aunque no tengan reserva. En Gestión y
en Vender se muestran la situación, la departamental y la afiliación de cada
legajo cuando se conocen. Si aparecen varias coincidencias, revisá el
nombre y el legajo antes de elegir. Para dar
crédito por primera vez, Administración toca **Asignar cupo**, ingresa el
importe, marca **Puede comprar con orden de compra** y guarda. Si ya existe
una ficha, usa **Abrir ficha → Editar / límite**. Los legajos asociados al
mismo usuario de Mi AJB comparten la misma cuenta. La consulta por sí sola
no abre una cuenta ni habilita compras.

En **Comedor y las demás bocas de venta de Miramar**, elegí **Orden de compra**
y buscá a la persona por su DNI o legajo. El cupo se comparte
entre estas bocas y sólo se descuenta la parte pagada con orden de compra.
Al anular la venta o liquidar las órdenes en Gestión se libera ese importe.
No hace falta una estadía. **Saldo** sigue usando la cuenta del huésped y no
se combina con órdenes de compra.

Para cerrar la cuenta de las órdenes, buscá la ficha en **Gestión → Afiliados**.
En **Cierre de cuenta corriente**, elegí la forma de pago, el porcentaje de
descuento si corresponde y la cantidad de cuotas. Si recibiste el pago,
marcá **Ya pagó**. En efectivo podés elegir la caja donde registrar el ingreso.
Verificá el medio, el importe y el estado en el resumen antes de tocar
**Generar e imprimir**. Si no marcaste **Ya pagó**, la liquidación queda
pendiente. El descuento de haberes siempre queda pendiente de la departamental.

- **Opciones de cobro por boca** (Gestión → Bocas y cajas → la boca): «Cobrar por
  transferencia», «Dividir el cobro en dos medios de pago» y «Alquileres por día». Vienen
  activadas sólo en la boca llamada «Recepción»; en las demás la caja no ofrece
  transferencia ni pago dividido y el servidor los rechaza (`FORMA_NO_HABILITADA`). Se
  guardan en `predio_config` con la clave `boca.opciones.<id>` (JSON con 1/0): viajan en
  la réplica y en los respaldos sin cambiar el modelo de datos, y `leerConfig` no las
  mezcla con la configuración general.
- **Artículos repetidos en Recepción de Miramar.** Cada vez que se elige o escanea un
  artículo se agrega un renglón independiente. Para cobrar un acampe de 4 días y otro de
  10 en el mismo ticket, elegí el acampe dos veces e ingresá los días en cada renglón.
  Si coinciden los días, ambos renglones se conservan igualmente en el original, el
  duplicado y las reimpresiones. Para varias unidades en un renglón, editá la cantidad.
  La disponibilidad y el control de stock tienen en cuenta la suma de las unidades.
- **Alquileres por día**: en una boca con esa opción, los productos de destino «Alquiler»
  (cabaña, dormi, acampe, silla…) se cobran por *cantidad × días* al precio por día, sin
  exigir ni mover stock. El renglón guarda `cantidad = unidades × días`, `unidad = "DIA"`
  y `etiquetas = {"dias","unidades"}`; el ticket imprime «2 X 3 DIAS». La caja muestra el
  panel «Alquileres por día» (`GET /ventas/alquileres`): el stock cargado en esa boca
  indica cuántas unidades existen y el panel resta las cobradas que siguen vigentes (una
  venta del día D por N días ocupa hasta D+N). Avisa cuando quedan menos libres, pero no
  bloquea; sin unidades cargadas no hay tope. En las bocas sin la opción el alquiler se
  comporta como antes: exige stock y no lo descuenta.
  - Con más de 12 alquileres, el panel primero ofrece qué se alquila («Cabañas», «Dormis»,
    «Mesas»…) y después las tarifas de ese grupo. El grupo es la primera palabra del nombre,
    sin distinguir mayúsculas, tildes ni plurales: no hay nada que configurar, pero conviene
    empezar igual los nombres de lo mismo.
  - En Gestión → Productos un alquiler lleva nombre, código, precio por día y, si se cuentan,
    las unidades. No tiene costo ni margen. Para cargar un tarifario, «Crear y cargar otro»
    deja el formulario listo con el código que sigue, y «Copiar» parte de uno ya cargado.
- **Nota de la venta**: en esas bocas el cobro admite una nota (cabaña, parcela, quién
  retira) que sale en el ticket y se puede completar o corregir después desde el detalle
  de la venta (`POST /ventas/:id/nota`, auditado; no cambia importes).
- **Stock inicial en otra boca**: al crear un producto, «Boca donde queda la cantidad
  inicial» (`boca_stock_id`) lo carga directo en Recepción u otra boca que guarde stock,
  sin traspaso. Para un producto que ya existe se usa «Sumar stock».
- **Varias sesiones**: un usuario puede tener el sistema abierto en varias PCs o pestañas
  a la vez; todas comparten su turno. Lo único exclusivo es el turno abierto de cada caja.
- **Salir sin cerrar la caja**: «Cerrar sesión» no exige el cierre. El turno con ventas o
  movimientos queda abierto a nombre del usuario y lo recupera al volver a ingresar. Para
  dejar el puesto en Miramar, el cajero elige **Terminar turno**.
- **Tomar una caja abierta**: si alguien se fue sin cerrar, quien llega puede tomarla
  (`POST /sesion/puesto` con `relevo: true`, previa confirmación en pantalla). Un turno
  vacío sólo se libera. En Miramar se confirma el turno anterior (`turno_anterior_id`),
  se registra el relevo y la caja sigue abierta. En el Parador quien llega cuenta el
  efectivo a ciegas y con ese conteo queda cerrado el turno anterior. Lo contado sigue
  como saldo de apertura y Administración recibe un aviso con la diferencia.
  Las anulaciones pendientes no dejan tomar la caja.
  - En los relevos que trasladan efectivo, si se contó mal, al rehacer el cierre cambia también el saldo con el
    que arrancó el turno actual. Cuando ese turno ya se cerró, la diferencia quedó en su
    cierre y el anterior no se toca (409 `CIERRE_POSTERIOR`).
  - Los relevos anteriores a diciembre de 2026 no se contaban: quedaron como cierre temporal
    y muestran «Contado» y «Diferencia» recién cuando Administración los completa.
  - No se le puede sacar la caja a quien la está usando: si su responsable registró una
    venta o un movimiento en los últimos 3 minutos y sigue con una sesión abierta, el
    pedido se rechaza con `CAJA_EN_USO` (dice desde qué hora se puede). Se destraba solo
    al pasar ese tiempo, o en el acto si el responsable cierra sesión. Administración y
    Supervisión, que pueden cerrar cualquier caja, no tienen ese freno.
  - El relevo queda en la auditoría con los nombres de quienes intervinieron.
- **Cambio inicial**: al empezar, quien atiende declara con cuánto cambio arranca
  (`POST /caja/apertura/declarar`); si lo deja para después, se le vuelve a preguntar la
  próxima vez que entra. Sólo suma: si declara menos de lo que el sistema
  tiene asentado, la caja no se toca y la apertura queda «No coincide» para
  Administración. «Cargar dinero recibido» (`POST /caja/ingreso`) registra más cambio
  durante el turno, con el detalle obligatorio. Retirar dinero sigue siendo de
  Administración o Supervisión.
- **Cajas deshabilitadas**: en Gestión → Bocas y cajas, «Deshabilitar» saca una caja de la
  pantalla de ingreso sin borrar su historia. No se puede con un turno abierto.
- **Materiales de uso interno**: al despachar una solicitud de un producto de destino
  «Uso interno», queda recibida en el mismo paso, sin esperar la confirmación del destino.
- Las órdenes remotas que usan estas funciones (`boca_stock_id`, `opciones` de una boca,
  nota de la venta) llevan la capacidad `recepcion-boca-v1`: esperan a que la notebook
  tenga esta versión. Nada de esto cambia el esquema ni el modelo del respaldo LAN.

## Balanza, venta por peso y conteo de stock al cerrar

- **Productos por peso** (Gestión → producto → «Se vende: Por peso (kg)»): stock, compras,
  traspasos y ventas en kilos (tres decimales = gramos) y precios por kilo. El «Número en la
  balanza (PLU)» arma el código del producto: PLU 14 → `2000140`.
- **Etiquetas de balanza** (`public/js/balanza.js`, lo usan el servidor y las pantallas): EAN-13
  `2` + PLU de 5 dígitos + `0` + gramos (5 dígitos) + verificador. `2000140004850` = producto
  `2000140` (jamón cocido), 485 g. Al escanearla la caja agrega un renglón con ese peso
  bloqueado y el precio por kilo; si la misma etiqueta ya está, pregunta si es otro paquete.
  Un pesable sin etiqueta pide el peso en kilos o gramos. El servidor comprueba que cada
  etiqueta sea del producto y traiga ese peso, y la guarda en `predio_venta_item.etiquetas`
  (`unidad = 'KG'`). El ticket imprime `0,485 KG  22.000,00/KG`. Prefijo y largo del código
  se cambian en Sistema → Configuración, con un probador de etiquetas.
- El sistema anterior dejó los productos de balanza (código `2000XXX`) con precio **por gramo**
  (jamón $22). El 2026-11-08 se pasaron a venta por kilo los 61 de Miramar con precio por gramo
  (orden remota, auditada en la notebook); quedaron por unidad facturas, pebetes, huevo, melón,
  ajo, papas fritas y pan de hamburguesa, y sin precio prueba, pollo y los de La Chocolata.
  Para otros: elegirlos en Gestión → Productos y «Vender por kilo» («está por gramo» = precios
  × 1.000 y stock/stock mínimo ÷ 1.000, movimiento «Paso a kilos»). `POST /productos/peso[/previa]`.
- **Enviar mercadería** aparece en Compras y Solicitudes para Administración, Supervisión
  con Almacén asignado y usuarios de boca habilitados individualmente. En **Usuarios**,
  Administración verifica el número de cuenta al pie del menú, marca **Almacén** en
  **Bocas que atiende**, activa **Enviar mercadería desde Almacén** y guarda. Puede dejar
  la contraseña vacía para conservarla. El permiso permite despachar sin pedido ni
  autorización por envío. No habilita Gestión ni modifica los permisos de caja.
  Para revocarlo se desmarca la casilla. También se revoca al quitar Almacén de la cuenta.
  Se registra en auditoría y se replica en `predio_config` como `usuario.envio.<id>`.
  Sólo el valor `1` habilita el envío y se comprueba dentro de la transacción de despacho.
  No se necesita migrar el esquema ni coordinar cambios del modelo de respaldo LAN.
  El menú local se actualiza al consultar avisos en Solicitudes o Compras una vez cerrados
  los formularios. Si la pestaña estaba abierta antes de la actualización, recargarla.
  Al despachar se descuenta de Almacén todo el envío, que debe tener stock suficiente.
  En **Solicitudes → Para recibir**, cada boca puede usar **Recibí** en una fila o
  marcar varias y elegir **Recibir seleccionados**. La casilla del encabezado marca
  los renglones de ese destino en la página visible. Si hay varios destinos, primero
  marcá una fila. Revisá las cantidades y desmarcá los faltantes o diferencias antes
  de **Confirmar recepción**. Lo desmarcado sigue pendiente. Si alguien ya recibió
  una de las filas elegidas, se cancela la operación completa para que puedas revisarla.
  La vista abarca las bocas asignadas y permite buscar por las observaciones.
  **Pedir productos** inicia una solicitud que aún necesita despacho.
- En **Inicio → Resumen por boca**, Administración y Supervisión pueden comparar
  el costo de la mercadería y el total vendido. Supervisión ve sus bocas asignadas.
  El informe abre en **Ayer** y **Enviada**. Elegí una boca o todas y las fechas desde y hasta.
  **Enviada** usa la fecha de despacho e incluye la mercadería en camino. **Recibida**
  usa la fecha de recepción. Ambas excluyen los envíos anulados.
  El costo usa el precio de compra del historial al despachar, con redondeo por
  renglón. Si falta ese precio o vale cero, el informe lo indica y muestra solo
  el costo conocido. **Vendido** suma las ventas confirmadas de todas las cajas
  del día completo, incluso si el turno sigue abierto. Si hay varias cajas, se muestra
  cuánto vendió cada una. **Noche desde** separa las ventas por la hora del ticket.
  Las anteriores a esa hora cuentan en **Mediodía** y las demás en **Noche**.
  Cambiar esa hora no modifica el total ni los cierres de caja.
  **Imprimir** y **Descargar PDF** mantienen los filtros y los importes de pantalla.
  **Ver detalle** muestra los productos enviados o recibidos por la boca en el
  período, aunque los importes coincidan. Cada renglón aparece una sola vez con
  el número de envío, la cantidad, el costo unitario y total y las fechas y horas
  del despacho y la recepción. **Pendiente** indica que aún no se confirmó.
  Si las listas difieren, podés ver solo los enviados o solo los recibidos.
  **Ver diferencia** muestra los productos con una sola de las dos fechas dentro
  del período. En ambas vistas, **Imprimir detalle** y **Descargar PDF** incluyen
  los productos visibles y los totales de la boca para el período.
- En Miramar, Administración y Supervisión disponen de dos acciones por envío.
  Desde **Solicitudes → Para recibir**, la boca de destino elige **Recibir todo** en
  cualquier renglón del envío. Revisá el número, los productos, las cantidades y las
  bajas y tocá **Confirmar recepción**. Incluye lo despachado y pendiente de ese envío
  en todas las páginas. Para una recepción parcial, usá **Solo este** o **Recibir seleccionados**.
  Desde **Solicitudes → No recibidas**, la boca de origen elige **Cancelar envío**,
  indica el motivo y confirma. Vuelve al origen únicamente la mercadería que sigue
  en camino. Lo ya recibido se conserva. Si cambió el envío mientras estaba abierta
  la confirmación, hay que volver a revisarlo. La cancelación queda en movimientos y auditoría.
- En **Gestión → Productos y stock general**, Administración y, en Miramar,
  Supervisión pueden **Sumar stock** y **Bajar stock**. Supervisión sólo puede
  ajustar productos activos en las bocas que tiene asignadas, incluido Almacén.
  Elegí la boca, el producto, la cantidad y el motivo. Si elegís otro motivo,
  completá las observaciones.
  - Para sumar, ingresá la cantidad adicional y tocá **Registrar alta**. Si había
    10 unidades y contaste 12, sumá 2 por **Diferencia de recuento**.
  - Para descontar, ingresá hasta el saldo disponible y tocá **Dar de baja**.
  - En **Más** podés consultar **Altas registradas** y **Bajas registradas**.
- En **Solicitudes → Traspaso directo** o **Gestión → Productos y stock general → Traspasos entre bocas**,
  Administración y, en Miramar, Supervisión pueden registrar la salida y la recepción en un solo paso.
  Supervisión debe tener asignadas las dos bocas y sólo puede traspasar productos activos.
  Elegí de dónde sale la mercadería y a dónde llega, agregá los productos con sus cantidades y
  tocá **Registrar traspaso**. El stock se actualiza en ambas bocas en ese momento.
  En Miramar, Administración y Supervisión pueden marcar **Baja al recibir** por producto
  cuando hay varios, o **Dar de baja todo en destino al recibir** para el conjunto.
  En **Enviar mercadería**, la baja se aplica al confirmar en la boca de destino.
  En el traspaso directo se aplica al registrarlo. La entrada y el consumo se registran
  juntos, así que la cantidad marcada no aumenta las existencias del destino.
  Si las ventas ya descuentan ese mismo insumo por receta, dejá la casilla desmarcada
  para evitar un doble descuento.
  Mi AJB retiene las órdenes de lote y las bajas por producto hasta que la notebook
  informe la capacidad `envios-lote-v1`.
- **Traspasos y pedidos entre bocas**: cualquier producto se puede partir (0,5 = la mitad) y
  las dos bocas quedan con stock: 1 kg de queso en el almacén, 0,5 kg a la confitería → 0,5 kg
  en cada una. Los pesables se pasan en kilos o gramos (o escaneando la etiqueta). Un compuesto
  que sale de un insumo (Café → paquete de café) manda una parte del insumo o, si se elige
  «Porciones» (`porciones: true` en la línea), el insumo equivalente; la observación y la
  auditoría guardan la conversión.
- **Conteo de stock al cerrar la caja** (`lib/api/conteo.js`, tablas `predio_conteo` y
  `predio_conteo_item`): opcional, lo activa Administración en Sistema → Configuración con el
  porcentaje del stock de la boca por cierre y la tolerancia en pesables. Antes de cerrar la
  caja el cajero cuenta a ciegas: la lista no trae lo que dice el sistema y, mientras el
  conteo está abierto, el stock, los movimientos y el disponible le responden 423
  `CONTEO_EN_CURSO` (la caja sigue vendiendo sin mostrar cantidades). Cada boca recorre todo su
  stock en rondas: no se repite un producto hasta contar todos. Las diferencias avisan
  (`CONTEO_DIFERENCIA`) a Administración —también en Mi AJB— y a Supervisión de la boca, que en
  Gestión → Productos y stock → Más → Conteos de stock ajusta cada una al conteo (movimiento
  `AJUSTE_CONTEO` por la diferencia) o la mantiene con motivo. Al terminar su turno el cajero debe tener el
  conteo enviado (409 `CONTEO_PENDIENTE`); si el turno se cierra sin contar, queda ANULADO.
  Al anular un cierre, el conteo ya enviado sigue valiendo para el que lo reemplaza.
- **Stock mínimo**: el aviso es para Administración y Supervisión de la boca; los cajeros ya
  no lo reciben (los avisos que tenían se cierran al volver a evaluar).
- Capacidad remota `conteo-balanza-v1`: Mi AJB retiene las órdenes de conteos, venta por kilo,
  unidad de producto y configuración de balanza/conteo hasta que la notebook se actualiza.

## Precios, compras y recordatorios

- En **Compras → Compras por producto** escaneá con Enter para consultar otro artículo
  sin conservar los filtros previos. También se puede buscar por nombre, código,
  proveedor, factura o remito. En **Gestión → ficha del producto → Compras** se ven
  sólo compras confirmadas, con proveedor, fecha, comprobante, cantidad, precio unitario
  pagado y subtotal. La fecha corresponde a la factura o, en su ausencia, al remito o a la carga.
  Toda Supervisión de Miramar puede consultar esos renglones. El comprobante completo y
  las compras sin confirmar o anuladas quedan limitados a las bocas asignadas o a Administración.
  Las compras de AJBGestion permanecen en **Sistema anterior** porque sus renglones
  no tienen un vínculo fiable con el catálogo actual.
- El precio unitario de compra y el costo de referencia admiten hasta tres decimales
  con coma. Los subtotales se redondean a centavos después de multiplicar y el total
  suma los renglones redondeados. Por ejemplo, 3.750 unidades a $12,347 dan $46.301,25.
  En productos por peso se mantienen la cantidad en kilos y el precio por kilo.
- Antes de publicar esta versión sobre una central existente, ejecutar desde el backend
  `node scripts/migrar-predios-costos.js --apply --target=production --allow-production`
  con la conexión DBA y TLS de producción. Comprobar con `--check` en lugar de
  `--apply`. La migración amplía cuatro columnas de MySQL sin modificar el esquema LAN.
- Cada compra ingresa en la boca marcada con **Recibe las compras** en Gestión → Bocas y
  cajas (en Miramar, Almacén). Antes de confirmarla, se eligen los productos que actualizarán su precio en
  caja. Los demás conservan su costo de referencia y su precio de venta. El costo
  efectivamente pagado queda en la factura, también cuando era una oferta.
- Con **Recibir como temporal** la mercadería queda disponible en esa boca.
  Desde Compras se pueden corregir cantidades, reemplazar productos y completar
  la factura definitiva. Cada corrección ajusta sólo la diferencia de stock.
  Si hay que retirar más de lo que queda en esa boca, se deben revisar primero
  las ventas y los traspasos.
- La diferencia entre los renglones y el total facturado se indica como
  **Redondeo automático** hasta cinco centavos inclusive, a favor o en contra.
  Se aplica al confirmar la compra. Si figura **Redondeo a confirmar**, marcá
  **Aplicar redondeo** en la revisión. Si supera el límite admitido, la diferencia
  aparece en rojo y hay que revisar los importes. El comprobante conserva ambos totales.
- Cada boca puede tener un margen de venta sobre el costo de referencia. En Gestión
  → Productos → Precios por boca se puede fijar un margen especial para ese producto.
  Si faltan ambos márgenes, la caja usa el precio general del producto. El precio
  de venta se redondea al siguiente múltiplo de $100 (por ejemplo, $1550 pasa a $1600).
  Los cambios de precio se consultan en el historial de la ficha.
- La revisión de precios se registra aparte de las modificaciones de nombre o código.
  Un cambio real de costo, margen o precio general, una compra con actualización o la confirmación explícita de
  revisión renuevan su fecha. El historial importado aporta la referencia anterior.
- Si un producto activo tiene stock positivo y lleva **más de cuatro meses calendario**
  sin revisar su precio, el administrador recibe un recordatorio. Gestión → Productos
  incluye el filtro «Precios pendientes de revisión» y su fecha. Se puede seguir vendiendo.
  Se revisa periódicamente sin internet; un recordatorio resuelto no se repite hasta
  que vuelva a vencer o reaparezca stock pendiente.

## Arranque, servidor único y HTTPS en la red local

- El instalador configura el arranque con Windows por defecto. La tarea `AJB Predio`
  ejecuta el supervisor y recupera caídas. Se puede instalar sin arranque automático.
  `herramientas/iniciar-servidor.bat`, `detener-servidor.bat`, `reiniciar-servidor.bat`
  y `configurar-arranque.bat` permiten controlarlo manualmente. Detener conserva el
  apagado intencional; reiniciar vuelve a habilitar el arranque automático.
- Cada instalación conserva la identidad de su equipo. Copiar la carpeta o base a otra
  PC no habilita un segundo escritor. Una instalación nueva vinculada debe activar su
  control una vez con Mi AJB; después sigue trabajando sin conexión. La LAN consulta
  servidores del mismo predio con mensajes autenticados y muestra el servidor existente.
  Mi AJB serializa la toma de control; reinstalar otra PC no reemplaza automáticamente
  al servidor dueño del predio.
- HTTPS local utiliza un certificado propio del predio, con el nombre de la notebook
  y sus IP, y conserva HTTP para compatibilidad. Para que cada PC deje de advertir sobre
  el certificado hay que instalar una vez la raíz pública desde el paquete
  `certificados-PCs` generado por el servidor, comprobando su huella SHA-256.
  Las claves privadas permanecen en el servidor con permisos de SYSTEM y administradores.
  La renovación del certificado del servidor conserva la misma raíz de confianza.

## PCs de respaldo y reemplazo automático sin internet

Una PC sola conserva el funcionamiento habitual. Para armar un grupo nuevo,
desde **cada PC Windows que vas a incorporar**, abrí la dirección HTTP habitual
del predio (por ejemplo `http://192.168.0.10:8080`) e ingresá como administrador.
En **Sistema → PCs de respaldo → Incorporar esta PC**, descargá y extraé el ZIP.
Ejecutá `INSTALAR-APOYO.bat` en esa misma PC y aceptá el permiso de Windows.

Al haber tres PCs listas, contando la principal, el sistema pausa las escrituras
para copiar la última base de la principal y activa el reemplazo automáticamente.
El instalador prepara «Sistema del Camping - Caja». Cada equipo incorporado puede
guardar una copia y participar en la elección del servidor. Con tres votantes, dos
pueden seguir operando tras la caída del tercero. Los equipos incorporados se
encuentran por su identidad en la misma LAN, incluso si el router les asigna
IPv4 nuevas. Usá el acceso de caja del escritorio después del cambio. Para
encontrarse, los equipos intercambian mensajes autenticados por UDP 39879 en
la red local. La actualización prepara esa regla en Windows. El navegador
puede usar HTTP. La incorporación y la réplica usan certificados internos.

En un grupo automático activo, desde una PC que sólo va a vender entrá como
administrador en **Sistema → PCs de respaldo → Descargar acceso de caja**.
Extraé el ZIP y ejecutá `INSTALAR-APOYO.bat`. El acceso de escritorio busca
al servidor en la LAN, conserva la dirección local y no suma un voto al grupo.

Desde el mismo panel, **Quitar respaldo** retira una PC del grupo. La baja se
confirma cuando la mayoría de los votantes que quedan tiene la última copia.
La PC de origen y la PC en servicio se conservan. Si quedan tres votantes,
primero incorporá otro respaldo y esperá a que vote para poder quitar uno.

Con una principal y una sola caja, incorporá la caja y elegí **Configurar relevo
manual con dos PCs** en **Sistema → PCs de respaldo**. Mantené las dos conectadas
para que cada venta que confirme la principal quede guardada en ambas. Si se
apaga la principal, volvé a abrir **Sistema del Camping - Caja** en la PC de
caja. Confirmá que la principal está apagada y autorizá el relevo con un
administrador del predio. La caja usa la última copia confirmada y puede
vender sin internet. Mientras esté sola, las operaciones se guardan en la
caja. La principal recibe esa copia antes de volver a atender.

El permiso de un ZIP vence en una hora y se usa en la PC donde se solicitó.
Si se interrumpe la instalación, usá `CONTINUAR-INSTALACION.bat` en la carpeta
que se creó en esa PC. Si había un servidor suelto del mismo predio en la ruta
estándar, el instalador lo detiene y conserva su carpeta y su base.

### Si Windows no deja iniciar el coordinador

Cada PC de un grupo automático ejecuta su coordinador, `windows/ajb-quorum.exe`.
Windows puede impedir que arranque: el Control inteligente de aplicaciones o un
antivirus bloquean a veces un programa sin firma digital. El 8/12/2026 pasó en
la notebook de Miramar después de reiniciar por Windows Update, y el servidor
quedó sin atender un día y medio, hasta que una actualización lo reinició.

Ahora el servidor lo vuelve a intentar solo:

- Un lanzamiento impedido se repite al segundo, a los 2, 4, 8… y después una vez
  por minuto, tanto en el arranque como al relanzar el coordinador tras una caída.
- Cualquier otra falla al preparar el grupo en el arranque (por ejemplo, Windows
  ocupado mientras se protege la carpeta del grupo) se reintenta a los 5, 10, 20
  y 40 segundos, y después una vez por minuto. Un reintento conserva el
  coordinador que ya estaba lanzado: nunca quedan dos a la vez.

Mientras dura, esa PC no puede ser el servidor. Si otra PC del grupo está
atendiendo, le reenvía los pedidos como cualquier respaldo y no le pide el
control hasta que su propio coordinador arranca. Si no hay otra, muestra la
pantalla de espera con la causa: «Windows no permitió iniciar el coordinador
del respaldo en esta PC (…). El sistema lo reintenta solo.» Para las demás
fallas de preparación el aviso es «El respaldo local todavía no pudo prepararse
en esta PC…» y el detalle queda sólo en el registro del servidor, porque puede
nombrar carpetas o cuentas de la PC. En cuanto Windows deja de impedirlo, el
grupo vuelve a elegir servidor sin que nadie reinicie nada. Si el aviso no se
va, hay que revisar el bloqueo en esa PC; los pasos para Miramar están en
`docs/mantenimiento-ssh.md`.

### Grupos ya configurados con un testigo separado

Estos grupos usan la incorporación por rol desde **Sistema → PCs de respaldo**:

1. Prepará el instalador de **Testigo** y ejecutalo como administrador en una PC
   de caja que quede encendida. Coordina el grupo y no guarda la base comercial.
2. Prepará un instalador de **Respaldo** por PC y ejecutá `INSTALAR-APOYO.bat`
   en cada una. La incorporación se hace por la red local; el paquete vence en
   una hora y corresponde a una sola PC.
3. Cuando estén incorporadas, elegí **Activar reemplazo automático**. Se pausan
   las operaciones brevemente para copiar la base actual, incluidos los cambios
   todavía pendientes de subir. Un corte durante este paso conserva la pausa y
   reanuda la misma copia al volver a arrancar.
4. Prepará el **Acceso de caja** en las otras PCs y usá el acceso compartido
   «Sistema del Camping - Caja». Abre siempre `http://127.0.0.1:8091` y sigue
   al servidor acreditado, conservando el origen y la sesión del navegador.

Si se interrumpe una instalación, ejecutá `CONTINUAR-INSTALACION.bat` dentro de
la carpeta que creó en esa PC. Reutiliza su identidad y certificados; no borres
esa carpeta para volver a empezar.

El administrador recibe un aviso con la PC que toma el control. Cuando vuelve
la principal, recibe la última copia y retoma el servicio; la otra vuelve a ser
respaldo. Con dos servidores, si uno falla se continúa desde la copia disponible
y se avisa que falta redundancia. Una copia atrasada nunca se activa como si
estuviera al día. El testigo tiene que estar disponible para operar en este modo.

Los datos entre servidores viajan por HTTPS con las autoridades públicas fijadas
durante la incorporación. Las copias completas se conservan cifradas. La identidad
física, claves propias y configuración de cada PC quedan fuera de la base replicada.
El testigo es único: copiar su carpeta a otro hardware no crea una segunda autoridad.

Sólo la PC en servicio sincroniza datos con Mi AJB; los respaldos también pueden
descargar actualizaciones de código firmado. Una actualización que cambie el
esquema requiere una transición coordinada del grupo y se retiene antes de
instalarla, para no migrar una sola PC y dejar respaldos incompatibles. Una versión
sin soporte del grupo nunca se usa como rollback. Las exportaciones `.ajbpredio`
no reemplazan una réplica central que ya tenga un grupo HA registrado.

## Recuperar un respaldo completo en otra PC

En una instalación o paquete completo actualizado, ejecutá
`herramientas/RECUPERAR-RESPALDO.bat` (o el mismo archivo dentro de `instalador`).
Elegí el archivo `.ajbrespaldo`, ingresá su clave y revisá el predio, la fecha y los
cambios pendientes. El asistente crea una carpeta nueva y deja la copia **detenida,
en espera**; conserva la base completa y sus identificadores de operaciones.
Para reincorporar la PC al grupo se usa el instalador de Respaldo con el testigo
disponible. Recuperar el archivo no instala servicios ni habilita otro escritor.

## Reglas de negocio que conviene recordar

- Solicitud entre bocas: el producto **sale** de la boca de origen (que lo despacha) y **llega** a
  la de destino (que confirma la recepción). El stock baja al despachar y sube al recibir.
  «Dar de baja automáticamente» consume lo recibido en el destino (Limpieza, Cabañas…).
- Los traspasos aceptan fracciones como 0,5. El despacho de un compuesto físico o de un insumo
  usado por una porción puede dejar stock negativo en el origen con confirmación explícita.
- La caja comprueba todas las cantidades en la boca del puesto. La venta directa descuenta
  unidades y la compuesta descuenta stock propio o su insumo. En Miramar la venta compuesta
  puede dejar ese saldo en negativo después del primer ingreso en la boca. El alquiler comprueba disponibilidad
  y conserva las unidades para el siguiente alquiler; en las bocas con «Alquileres por día»
  se cobra por cantidad y días sin comprobar stock.
- Disponible de un afiliado = límite − consumos con descuento todavía sin liquidar.
- Ya no hay clave del día: las autorizaciones en la PC de caja (pedir productos, ver todas
  las ventas de la caja) las aprueba el administrador con su usuario y su contraseña, o a
  distancia desde su cuenta.
