# Estado del proyecto

Última actualización: 27/11/2026, rama `refactor/saas-multitenant`.

## Terminado y verificado

| Etapa | Qué | Verificación |
|---|---|---|
| 1 | Diagnóstico y auditoría | [ARQUITECTURA.md §1](ARQUITECTURA.md) |
| 2 | Esquema multi-tenant (`supabase/migrations/0000`–`0100`) | Se aplica sobre una base vacía y sobre una base con el esquema v1 |
| 2 | Importación de datos v1 (`0400`, `app.import_legacy_data`) | `tests/db/legacy.test.ts` (7 tests) |
| 3 | RLS, roles, permisos por columna, auditoría, inmutabilidad (`0200`) | `tests/db/security.test.ts` (81 tests, incluye las vistas nuevas) |
| 3 | RPC de membresías, cobranzas y acceso (`0300`) | `tests/db/billing.test.ts` (21) y `tests/db/access.test.ts` (23) |
| 4 | Vistas de lectura por gimnasio y en su zona horaria (`0500`: `member_overview`, `membership_overview`, `payment_overview`, `access_overview`) | Tests de seguridad y de la capa de datos |
| 4 | App nueva (`web/`): Vite + React + TypeScript, sidebar, sesión, selector de gimnasio, permisos por rol en la interfaz | Probada en el navegador (escritorio y móvil) |
| 4 | **Socios:** listado con búsqueda (nombre, DNI, teléfono, email), filtros por estado y plan guardados en la URL, alta y edición con validación, baja y reactivación | `tests/web/members-ui.test.tsx` (7) + navegador |
| 4 | **Ficha del socio:** estado, deuda, saldo a favor, contacto con WhatsApp, e historiales de membresías, cuotas, pagos y accesos | Navegador + tests |
| 4 | **Membresías:** vender un plan o pase (fecha de inicio, renovación automática, descuento con motivo, a prueba de doble click) y cancelar con motivo | Navegador + tests |
| 4 | Capa de datos con dos implementaciones (modo demo sobre PGlite y Supabase) y errores centralizados en español | `tests/web/gateway.test.ts` (15) y `format.test.ts` (8) |
| 5 (parcial) | **Cobrar** desde la ficha del socio (total o por cuota, medios de pago, saldo a favor, comprobante numerado) | Navegador + tests de interfaz y capa de datos |
| 6 (parcial) | **Recepción**: buscar socio, Enter registra la entrada, resultado verde/rojo con motivo, últimos movimientos | Navegador + tests |
| 7 (parcial) | **Resumen**: cobrado hoy y en el mes, deuda vencida, entradas de hoy, cobros por medio (`gym_dashboard`, migración 0600) | Navegador + tests |
| — | Corrección de inyección de fórmulas en el CSV de la v1 | Revisión de código (la v1 no tiene tests) |

Total: 171 tests pasando (`npm test`), más las verificaciones de tipos (`npm run typecheck`) y el build (`npm run build`).

**Modo demo de la app nueva:** sin variables de Supabase, la app arranca con un Postgres real dentro
del navegador (PGlite, guardado en IndexedDB) que tiene las mismas migraciones, RLS y RPC que
producción, y 14 socios de ejemplo. "Reiniciar demo" vuelve a los datos iniciales. PGlite se carga
sólo en el modo demo: con Supabase configurado no se descarga.

## Importante antes de aplicar en producción

- **La interfaz v1 (`index.html` + `js/`) todavía usa las tablas de la v1.** Al aplicar las
  migraciones, esas tablas se renombran a `legacy_*` y el modo conectado de la v1 deja de funcionar.
  Las migraciones **no se deben aplicar en el Supabase de producción** hasta que la app nueva cubra
  también el cobro (etapa 5), porque hoy la v1 es la única que permite registrar pagos.
- **El gateway de Supabase (`web/src/lib/gateway/supabase.ts`) no se probó contra un Supabase real.**
  Usa las mismas vistas y RPC que el modo demo (esas sí están probadas), pero falta validarlo en un
  proyecto de prueba.

## Pendiente

| Etapa | Qué |
|---|---|
| 5 | Cobranzas en la app: anular pagos, recargos y descuentos sobre cuotas, comprobante imprimible o PDF, conciliación y reportes. Recargo automático por mora: hoy es manual |
| 5 | Planes y pases en la app: alta y edición de productos (hoy sólo por SQL o API) |
| 6 | Recepción: salida, emitir y leer QR con cámara |
| 7 | Resumen (dashboard), configuración del gimnasio, gestión del equipo, exportar CSV y recordatorio de cuota por WhatsApp como en la v1. Publicar la app nueva en GitHub Pages en lugar de la v1 |
| 8 | E2E con Playwright de los flujos críticos (cobrar, anular, check-in) y manual de uso |
| — | Programar `renew_memberships` todos los días (pg_cron en Supabase, llamando a `app.renew_memberships_internal`) |
| — | Límite de gimnasios por usuario o alta comercial controlada. Hoy cualquier usuario autenticado puede llamar a `create_gym` |
| — | Para el rol profesor, "Al día" sólo significa que tiene un plan vigente, porque ese rol no ve las deudas. Conviene cambiarle la etiqueta |

## Requiere integración externa

- **Invitaciones de empleados por email:** necesitan una Edge Function con la service role. Hoy
  `set_staff` exige que el usuario ya exista en Auth.
- **Cobro online o link de pago de Mercado Pago:** necesita credenciales de Mercado Pago, una Edge
  Function de webhook y la conciliación automática contra `payments.reference`.
- **Lectores QR físicos:** el contrato ya está (`check_in` con `p_qr_token`). Falta el adaptador
  para el hardware que se elija.
- **Validación contra Supabase real:** los tests usan el Postgres de PGlite con un stub de `auth`.
  Antes de producción hay que aplicar las migraciones en un proyecto Supabase de prueba y repetir
  los flujos críticos.
