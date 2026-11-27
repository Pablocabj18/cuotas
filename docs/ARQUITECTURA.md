# Arquitectura — plataforma de gestión de gimnasios

Este documento describe el modelo multi-tenant (etapas 2 y 3). El estado de cada módulo está en
[ESTADO.md](ESTADO.md).

## 1. Diagnóstico de la versión 1

La v1 es una app estática (HTML + JS sin build) con tres tablas en Supabase. Funciona bien para un
único dueño: libro mensual de cuotas, cobro y anulación, recordatorio por WhatsApp, CSV, ABM de
socios con baja lógica, planes y modo demo. Además construye el DOM sin `innerHTML`, así que no tiene XSS.

| # | Severidad | Hallazgo en v1 | Solución en v2 |
|---|---|---|---|
| S1 | Crítico | RLS `using (true)`: cualquier usuario autenticado lee y modifica todo. La protección real dependía de apagar el signup a mano. | RLS por pertenencia activa al gimnasio y por rol. Un usuario autenticado sin gimnasio no ve nada (con tests). |
| S2 | Crítico | No hay tenant. `settings` es una única fila. | `gym_id` en todas las tablas y FK compuestas `(gym_id, id)`. |
| S3 | Alto | "Anular" borraba el pago. | Anulación con motivo, usuario y fecha. El borrado está bloqueado por trigger y todo queda en `audit_log`. |
| S4 | Alto | `on delete cascade` borraba el historial de pagos del socio. | Los socios no se borran (trigger). Las FK no son en cascada. |
| S5 | Alto | No hay roles. | owner, admin, cashier, receptionist y trainer, con alcance opcional por sucursal. |
| S6 | Alto | Las validaciones estaban sólo en el cliente. | Constraints en la base y RPC que validan montos, fechas, pertenencia e idempotencia. |
| S7 | Medio | Inyección de fórmulas en el CSV. | Corregido en `js/app.js`: se antepone un apóstrofo a los textos que empiezan con `= + - @`. |
| S8 | Bajo | supabase-js desde un CDN sin SRI. Las fuentes cargan desde Google. | Pendiente para la etapa 7: el paquete npm queda empaquetado con Vite. |
| A1 | Alto | Mezclaba la obligación con el pago (`unique(member, period)`). La deuda se calculaba con el precio actual. | Las obligaciones, los pagos y las imputaciones son tablas separadas. El precio se guarda como foto en la membresía. |
| A2 | Medio | `plan_id` apuntaba a un JSON, sin FK. | Tabla `products` con FK. |

## 2. Principios

1. **Tenant = gimnasio.** Todo dato de negocio lleva `gym_id`. Las FK entre tablas de negocio son
   compuestas `(gym_id, id)`, así que la base rechaza un pago del gimnasio A imputado a un socio del B,
   aunque alguien manipule los identificadores o saltee la API.
2. **Autenticado ≠ autorizado.** Las políticas usan `gym_id in (select app.gyms_with_role(...))`,
   que se evalúa una vez por consulta.
3. **La API sólo puede leer el dinero.** `memberships`, `charges`, `payments`, `payment_allocations`,
   `charge_adjustments`, `access_events` y `audit_log` no tienen permisos de escritura para
   `authenticated`. Se escriben con RPC `security definer` (`search_path = ''`) que:
   - verifican el rol en **ese** gimnasio;
   - buscan cada recurso por `(id, gym_id)`, de modo que un id ajeno responde igual que uno inexistente (anti-IDOR);
   - bloquean la fila del socio (`FOR UPDATE`), lo que serializa las operaciones concurrentes sobre su dinero o sus accesos;
   - exigen una `idempotency_key`, así que reintentar no duplica.
4. **El historial es inmutable.** Hay triggers que impiden, incluso al superusuario:
   - borrar pagos, obligaciones, imputaciones, ajustes, accesos, socios o auditoría;
   - reescribir el monto, socio o fecha de un pago, o los términos de una membresía.
5. **Permisos mínimos.** Supabase otorga ALL a `anon` y `authenticated` por defecto. Las
   migraciones revocan todo y otorgan columna por columna: por ejemplo, `gym_id` no es actualizable
   y `token_hash` no es legible.
6. **Secretos.** El frontend sólo usa la URL y la anon key. Lo que necesite la service role
   (invitaciones por email, webhooks de pago) va en Edge Functions. No hay secretos en el repositorio.

## 3. Modelo de datos

```
gyms ─┬─ gym_counters (numeración de comprobantes)
      ├─ branches
      ├─ staff_memberships (user_id, role, branch_id?)
      ├─ products ── product_branches
      ├─ members ─┬─ memberships (foto del producto: precio, vigencia, ingresos, restricciones)
      │           │      └─ charges (obligación) ── charge_adjustments (recargo/descuento)
      │           ├─ payments (dinero recibido) ── payment_allocations ──► charges
      │           ├─ member_credentials (hash del QR)
      │           └─ access_events (aceptados y rechazados, con motivo)
      └─ audit_log (sólo inserción, por triggers)
```

| Concepto | Tabla | Notas |
|---|---|---|
| Plan comercial | `products` | Tipos `membership` (mensual 1, trimestral 3, semestral 6, anual 12 meses o 1 año), `day_pass`, `week_pass`, `visit_pack` y `custom`. Configura precio, duración, ingresos incluidos, tope diario, días, horario, sucursales y renovación automática. |
| Membresía | `memberships` | Lo contratado, con la foto del producto. Cambiar el precio de un producto no altera lo vendido. `visits_used ≤ visits_total` está garantizado por un constraint. |
| Obligación de pago | `charges` | Lo que se debe, con su vencimiento. Hay a lo sumo una obligación abierta por membresía. Sólo se puede anular, con motivo, y si no tiene pagos. |
| Pago | `payments` | El dinero recibido: medio, comprobante correlativo por gimnasio, referencia, conciliación y anulación auditada. |
| Imputación | `payment_allocations` | N a N entre pagos y obligaciones: permite pagos parciales, que un pago cubra varias deudas y que lo no imputado quede como saldo a favor (pago anticipado). |
| Pase | `memberships` con `visits_total` | El consumo se registra sólo en un `check_in` aceptado. |
| Acceso | `access_events` | Registra entradas y salidas, aceptadas y rechazadas, con motivo, método (manual o QR) y la membresía usada. |

Vistas con `security_invoker`, que respetan la RLS de quien consulta: `charge_balances` (total,
pagado, saldo y estado pending/partial/paid/void), `payment_balances` (imputado y saldo a favor) y
`member_balances` (deuda, deuda vencida y saldo a favor).

## 4. Roles

| Acción | owner | admin | cashier | receptionist | trainer |
|---|:-:|:-:|:-:|:-:|:-:|
| Ver socios, membresías y accesos | ✓ | ✓ | ✓ | ✓ | ✓ |
| Alta y edición de socios | ✓ | ✓ | ✓ | ✓ | |
| Ver obligaciones y pagos | ✓ | ✓ | ✓ | ✓ | |
| Vender membresías y pases, cobrar, registrar ingresos, emitir QR | ✓ | ✓ | ✓ | ✓ | |
| Recargos, cargos manuales, conciliación, renovaciones | ✓ | ✓ | ✓ | | |
| Descuentos, anular pagos y obligaciones, cancelar membresías | ✓ | ✓ | | | |
| Catálogo, sucursales y configuración | ✓ | ✓ | | | |
| Gestionar equipo | ✓ | ✓ (sin owners ni admins) | | | |
| Ver auditoría | ✓ | ✓ | | | |

Un empleado con `branch_id` sólo registra accesos en su sucursal. Nadie puede cambiar su propio rol,
y un gimnasio no puede quedar sin owner.

## 5. Operaciones (RPC)

Todas se llaman con `supabase.rpc(nombre, args)`. Los errores son códigos estables (`forbidden`,
`member_not_found`, `invalid_amount`, `reason_required`, ...) que el frontend traduce.

| RPC | Qué hace |
|---|---|
| `create_gym(name, slug, timezone)` | Crea el gimnasio, al usuario como owner, una sucursal inicial y el contador de comprobantes. |
| `set_staff(gym, email, role, branch?, active?)` | Da de alta o modifica un empleado. El usuario tiene que existir en Auth. |
| `sell_membership(gym, member, product, key, start?, auto_renew?, discount?, reason?)` | Crea la membresía y la obligación, y aplica el saldo a favor. |
| `cancel_membership(gym, membership, reason)` | Cancela la membresía y corta la renovación. |
| `renew_memberships(gym, as_of?)` | Genera los próximos períodos de las membresías con renovación automática. Es idempotente y se pone al día con períodos atrasados. |
| `create_charge`, `add_charge_adjustment`, `void_charge` | Cargos manuales, recargos y descuentos, y anulación con motivo. |
| `register_payment(gym, member, amount, method, key, received_at?, branch?, reference?, notes?, charge_ids?)` | Registra el cobro: asigna el número de comprobante e imputa a las obligaciones, de la más vieja a la más nueva, o a las indicadas. |
| `void_payment(gym, payment, reason)` | Anula el pago, que queda en el historial con el estado anterior en la auditoría. |
| `apply_member_credit`, `reconcile_payments` | Aplican el saldo a favor y concilian pagos. |
| `issue_member_qr(gym, member)` | Devuelve un token (`gq1.` + 64 hex) una sola vez y guarda sólo su SHA-256. Revoca el QR anterior. |
| `check_in(gym, branch, key, member? \| qr_token?)` | Valida y registra el ingreso. Ver la sección 6. |
| `check_out(gym, branch, member, key)` | Registra la salida. |

## 6. Reglas de ingreso (`check_in`)

El orden de validación es:

1. Socio inactivo → `member_inactive`.
2. Ingreso aceptado dentro de la ventana de `duplicate_entry_minutes` → `duplicate_entry`.
3. Buscar una membresía elegible: vigente hoy (en la zona horaria del gimnasio), con la sucursal, el
   día, el horario, los ingresos y el tope diario permitidos. Si no hay ninguna, se devuelve el motivo exacto:
   `no_membership`, `membership_expired`, `membership_not_started`, `branch_not_allowed`,
   `outside_schedule`, `no_visits_left` o `daily_limit_reached`.
4. Si la política es `block_overdue` y hay deuda vencida más allá de `debt_grace_days` → `overdue_debt`.
5. Si se acepta y es un pase por ingresos, se descuenta un ingreso. Siempre se registra el evento.

Si el socio tiene una membresía por tiempo y un pack, se usa primero la de tiempo, así el pack no se
consume. Reenviar la misma `idempotency_key` (por ejemplo, una doble lectura del QR) devuelve el
mismo evento y no vuelve a consumir.

**Integración con lectores QR:** el lector, o la app de recepción, envía el contenido del QR como
`p_qr_token`. Un QR inválido, revocado o de otro gimnasio queda registrado como `invalid_credential`.

## 7. Tests

`npm test` ejecuta Postgres real (PGlite, sin Docker) con un entorno que imita a Supabase: roles
`anon`, `authenticated` y `service_role`, `auth.uid()`, y los privilegios por defecto que otorga Supabase.

- `tests/db/security.test.ts`: anon, usuario sin gimnasio, aislamiento A/B, IDOR, roles, inmutabilidad y auditoría.
- `tests/db/billing.test.ts`: obligaciones, pagos parciales y anticipados, imputación, idempotencia, comprobantes, ajustes, anulaciones y renovaciones.
- `tests/db/access.test.ts`: reglas de ingreso, packs, tope diario, deuda, QR, sucursal y salida.
- `tests/db/legacy.test.ts`: importación desde el esquema v1 original.

**Limitación:** PGlite usa una sola conexión, así que no hay tests de concurrencia real. La
protección contra condiciones de carrera se apoya en el `FOR UPDATE` sobre el socio, en los
constraints únicos (idempotencia y una obligación abierta por membresía) y en el `check` de
`visits_used`. Conviene validarla con un test de carga contra un proyecto Supabase de prueba.
