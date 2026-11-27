import { describe, expect, test } from "vitest";
import { initials, money, productSummary, relativeDay, shortDate, weekdays } from "../../web/src/lib/format";
import { can } from "../../web/src/lib/permissions";
import { AppError, toAppError } from "../../web/src/lib/errors";
import { sanitizeSearch } from "../../web/src/lib/gateway/supabase";

const nbsp = (s: string) => s.replace(/ /g, " ");

describe("formatos", () => {
  test("money sin decimales cuando es entero, con decimales si hacen falta", () => {
    expect(nbsp(money("32000.00"))).toBe("$ 32.000");
    expect(nbsp(money("1500.50"))).toBe("$ 1.500,50");
    expect(nbsp(money(null))).toBe("$ 0");
  });

  test("fechas cortas y relativas", () => {
    const now = new Date(2026, 10, 27, 12);
    expect(shortDate("2026-11-05", now)).toBe("5 nov");
    expect(shortDate("2025-01-31", now)).toBe("31 ene 2025");
    expect(shortDate(null)).toBe("—");
    expect(relativeDay(new Date(2026, 10, 27, 8).toISOString(), now)).toBe("Hoy");
    expect(relativeDay(new Date(2026, 10, 26, 23).toISOString(), now)).toBe("Ayer");
    expect(relativeDay(new Date(2026, 10, 17).toISOString(), now)).toBe("Hace 10 días");
    expect(relativeDay(null, now)).toBe("Nunca");
  });

  test("iniciales", () => {
    expect(initials("Lucía Fernández")).toBe("LF");
    expect(initials("  ana  maría  lópez ")).toBe("AL");
    expect(initials("Cher")).toBe("C");
  });

  test("resumen de producto", () => {
    expect(productSummary({ duration_unit: "month", duration_count: 1, visits_included: null, allowed_weekdays: null, access_start: null, access_end: null })).toBe("1 mes");
    expect(productSummary({ duration_unit: "month", duration_count: 2, visits_included: 8, allowed_weekdays: [1, 2, 3, 4, 5], access_start: "07:00:00", access_end: "12:00:00" }))
      .toBe("2 meses, 8 clases, lun a vie, 07:00 a 12:00");
    expect(weekdays([6, 0])).toBe("dom, sáb");
  });
});

describe("permisos de interfaz", () => {
  test("profesor no ve dinero; recepción no cancela", () => {
    expect(can("trainer", "money.view")).toBe(false);
    expect(can("receptionist", "memberships.sell")).toBe(true);
    expect(can("receptionist", "memberships.cancel")).toBe(false);
    expect(can(undefined, "members.edit")).toBe(false);
  });
});

describe("errores", () => {
  test("códigos de RPC → mensaje claro", () => {
    expect(toAppError(new Error("reason_required"))).toMatchObject({ code: "reason_required" });
    expect(toAppError({ message: "forbidden", code: "42501" })).toMatchObject({ code: "forbidden" });
  });

  test("errores crudos de Postgres nunca llegan al usuario", () => {
    const e = toAppError({ message: 'duplicate key value violates unique constraint "members_gym_id_document_id_key"', code: "23505" });
    expect(e).toMatchObject({ code: "document_taken" });
    const u = toAppError(new Error("something exploded: SELECT * FROM x"));
    expect(u).toBeInstanceOf(AppError);
    expect(u.message).not.toMatch(/SELECT/);
  });
});

describe("búsqueda en Supabase", () => {
  test("no permite inyectar filtros de PostgREST", () => {
    expect(sanitizeSearch("ana,status.eq.inactive")).not.toMatch(/[,.]/);
    expect(sanitizeSearch("a(b)c*")).toBe("a b c");
  });
});
