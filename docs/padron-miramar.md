# Padrón histórico de Mi AJB para Miramar

## Uso diario

En Gestión → Afiliados, buscá un legajo completo, un DNI o al menos tres letras del nombre. El padrón aparece también en las búsquedas por identificador de las cajas. Si hay más de una coincidencia hay que elegir la persona. Sólo Administración puede asignar cupo. Las ventas, las órdenes y los saldos que ya existían se conservan.

La notebook consulta a Mi AJB al conectarse y cada diez minutos. Sistema → Sincronizar ahora adelanta la consulta. La búsqueda y la gestión del cupo funcionan con la copia local. Para reservar, Recepción sigue consultando disponibilidad y tarifas en Turismo. Puede completar los datos que faltan de un titular importado como particular, sin habilitar su cuenta. La cotización se revierte hasta confirmar.

En Compras → Cargar compra, **Borrar fecha** quita la fecha de factura y **Limpiar compra** descarta el borrador con confirmación. Si hay sólo remito, se usa su fecha para las consultas.

## Primera instalación

El archivo es una entrada privada de la migración local. No se sube al repositorio, al sitio ni a la notebook. Primero se crea la tabla central en el entorno de destino. Ejecutar desde BACKEND con las opciones de conexión de las migraciones de Mi AJB. Para producción se agregan `--target=production --allow-production`, TLS verificado y el puerto del túnel cuando corresponda.

```sh
node scripts/importar-padron-maestro.js --solo-esquema --apply --confirm=ESQUEMA_PADRON
node scripts/importar-padron-maestro.js --archivo=<ruta> --check
node scripts/importar-padron-maestro.js --archivo=<ruta> --apply --confirm=IMPORTAR_MAESTRO --sha256=<huella>
```

El primer paso permite desplegar la API sin cargar personas todavía. Revisar los recuentos de la simulación. La carga pide la huella del archivo revisado. Toma el candado de importación y confirma usuarios, vínculos e historial juntos. Repetir el mismo archivo comprueba los totales sin duplicar altas. Un maestro distinto no reemplaza la carga inicial. Las correcciones de nombre, DNI, legajo principal o departamental se hacen en el usuario de Mi AJB.

## Criterios de identificación

- El legajo identifica una fila. Varios legajos con el mismo DNI válido y el mismo nombre normalizado comparten usuario. Si ninguno era titular previo, se muestra el legajo menor como principal. Los demás se pueden buscar.
- La migración reutiliza una cuenta sólo si coincide el DNI, el nombre y un legajo. Si ya hay una cuenta con ese nombre y DNI pero el legajo no coincide, la carga se detiene. No reemplaza claves, permisos ni datos de cuentas preexistentes.
- Si falta un DNI fiable o hay nombres incompatibles para el mismo número, se conserva el dato original para revisión y se deja el DNI sin asignar en las altas. Las filas sin nombre identificable quedan sólo en `usuario_padron`. Para revisar sin exponer datos de contacto, consultar `SELECT fila, revision FROM usuario_padron WHERE revision IS NOT NULL ORDER BY fila`.
- Cuando el nombre no tiene coma, el corte entre apellido y nombres es aproximado. Se respetan prefijos habituales de apellidos compuestos. Para las departamentales se usa una equivalencia por nombre del catálogo, independiente de los identificadores actuales. Un código sin correspondencia queda sin asignar. Los valores fuente se conservan en `origen`.
- Las altas se registran como invitados inhabilitados, con módulos apagados y un marcador de contraseña aleatorio individual. No se envían correos. No se infieren vigencia ni derechos de `cod_sit`, sexo, fechas, longitud del legajo o existencia en el padrón. `usuario_padron.afiliado` admite desconocido, sí o no. Las habilitaciones de cuenta y el cupo local son decisiones independientes.

## Verificación

La instalación autorizada de MIRAMAR descarga sólo identificador de usuario, nombre, legajo, DNI cuando está disponible, departamento y situación de afiliación. La huella SHA-256 se calcula sobre las filas ordenadas. Si no cambiaron sólo se transmite el recuento y la versión. En la notebook, comprobar la versión y el total en `datos/padron-miramar-<id>.db`, tabla `version`. Ejecutar `PRAGMA quick_check` y contrastar `COUNT(*)` de `persona` con la central. La base del padrón es independiente de la base comercial, el registro de sincronización y las copias de coordinación LAN.
