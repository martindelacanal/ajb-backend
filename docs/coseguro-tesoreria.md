# Exportación de reintegros para Tesorería

En **Coseguro médico → Tesorería → Exportar para Tesorería**, el auditor puede revisar los importes antes de descargar. Servicios Sociales accede desde **Exportar para Tesorería** y puede descargar sin confirmar cambios de estado.

## Preparar un lote

1. Elegir **Aprobadas** y aplicar los filtros. La exportación considera todas las páginas del listado. Con **Todas** y sin filtro de estado, incluye solo las aprobadas por Servicios Sociales.
2. Revisar la cantidad de solicitudes, el total autorizado y las exclusiones. Si se eligieron otros estados, la pantalla indica cuántas solicitudes ya están exportadas, en pago o liquidadas.
3. Usar **Descargar Excel por grupo (ZIP)** para bajar los grupos con movimientos. También se puede descargar cada archivo por separado.
4. Verificar las descargas. **Marcar como exportadas** permite confirmar exclusivamente las aprobadas de los grupos descargados. Cerrar sin confirmar conserva los estados. Si se corrigió un lote, volver a descargarlo antes de confirmar.

La carga de solicitudes sigue abierta durante la exportación. El límite es de 5.000 solicitudes por consulta de Tesorería. Para volúmenes mayores, dividir por fecha de solicitud o departamental.

## Destinos

| Grupo | Criterio | Archivo de entrega |
| --- | --- | --- |
| Afiliados | Legajo del titular de cinco o más dígitos, también para prestaciones odontológicas | CSV de afiliados |
| Empleados | Legajo de uno a cuatro dígitos, otras prestaciones | PDF para carga manual |
| Odontología de empleados | Legajo de uno a cuatro dígitos, odontología o préstamo odontológico | PDF para el odontólogo, con imputación |

Se conserva el legajo como texto y se ordena por su valor numérico y por solicitud. Los legajos ausentes, no numéricos o solo con ceros, las solicitudes sin monto autorizado y los afiliados sin CBU válido se listan para revisión fuera de los archivos por grupo. El control del CBU comprueba su formato y dígitos verificadores. No consulta al banco.

## Formatos

- **Reintegros** conserva las 15 columnas de la planilla original. El total suma el monto autorizado de las filas visibles. El CBU lleva el prefijo `CBU` para preservar los 22 dígitos. En solicitudes para familiares, «Integrante» es el orden de alta en la familia de MiAJB, incluidos los inactivos. Para el titular, «Integrante» y «Solicitante» quedan vacíos.
- **Para CSV** es la segunda hoja del Excel de afiliados. Al guardar esa hoja como CSV, se conservan las 14 columnas desde ID hasta Imputacion, con fechas en formato General de Excel e importes con punto y dos decimales. No contiene cabeceras, CBU ni totales. El botón **CSV** genera directamente ese formato con punto y coma, fin de línea CRLF y codificación Windows-1252. Confirmar el formato con un archivo aceptado por el sistema de destino antes de usar la importación directa en DOS.
- **PDF** muestra titular, legajo, fecha, CUIT y emisor de la factura, concepto, monto y fecha de autorización. Agrupa las solicitudes repetidas de cada legajo con su subtotal. El de odontología incluye además la imputación.
- **Listado general de consulta** mantiene el CSV anterior de MiAJB. Los archivos para carga manual y el informe del tablero no contienen CBU.

La exportación no realiza transferencias ni modifica los archivos de DOS. La acreditación bancaria se registra en **Subir liquidación del banco**.
