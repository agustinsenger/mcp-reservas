import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AlmacenEnArchivo, AlmacenEnMemoria } from "../src/almacen.js";
import { ErrorDeReserva, ServicioDeReservas, type DatosReserva } from "../src/servicio.js";

const ahora = () => ({ fecha: "2027-03-10", hora: "18:00" }); // miércoles
const datos = (cambios: Partial<DatosReserva> = {}): DatosReserva => ({
  sucursal: "costanera", // capacidad 24
  fecha: "2027-03-12",
  hora: "21:00",
  personas: 4,
  nombre: "Ana Ruiz",
  telefono: "343 555 0101",
  ...cambios,
});
const nuevo = () => {
  const almacen = new AlmacenEnMemoria();
  return { almacen, servicio: new ServicioDeReservas(almacen, ahora) };
};
const falla = (accion: () => unknown, codigo: string) =>
  assert.throws(accion, (e) => e instanceof ErrorDeReserva && e.codigo === codigo);

/** Ocupa lugares con grupos de hasta 10 personas y teléfonos distintos. */
function ocupar(servicio: ServicioDeReservas, hora: string, total: number) {
  for (let i = 0; total > 0; i++, total -= 10) {
    const telefono = `3435${hora.replace(":", "")}${String(i).padStart(2, "0")}`;
    servicio.crear(datos({ hora, personas: Math.min(10, total), telefono }));
  }
}

test("crea una reserva y la encuentra con el teléfono en otro formato", () => {
  const { servicio } = nuevo();
  const { reserva, yaExistia } = servicio.crear(datos());
  assert.equal(yaExistia, false);
  assert.equal(servicio.buscar(reserva.codigo, "+54 9 343 555-0101").nombre, "Ana Ruiz");
});

test("repetir el pedido no duplica la reserva", () => {
  const { almacen, servicio } = nuevo();
  const primera = servicio.crear(datos());
  const segunda = servicio.crear(datos({ telefono: "+54 9 343 555-0101" }));
  assert.equal(segunda.yaExistia, true);
  assert.equal(segunda.reserva.codigo, primera.reserva.codigo);
  assert.equal(almacen.leer().length, 1);
});

test("el mismo pedido con otra cantidad de personas es un conflicto", () => {
  const { servicio } = nuevo();
  servicio.crear(datos());
  falla(() => servicio.crear(datos({ personas: 6 })), "RESERVA_DISTINTA");
});

test("no supera la capacidad, ni siquiera con horarios que se superponen", () => {
  const { servicio } = nuevo();
  ocupar(servicio, "21:00", 22);
  falla(() => servicio.crear(datos({ hora: "21:00" })), "SIN_LUGAR");
  falla(() => servicio.crear(datos({ hora: "20:00" })), "SIN_LUGAR"); // todavía están a las 21
  falla(() => servicio.crear(datos({ hora: "22:00" })), "SIN_LUGAR"); // aún no se fueron
  assert.deepEqual(servicio.disponibilidad("costanera", "2027-03-12", 4), [
    "12:00", "12:30", "13:00", "13:30",
  ]);
  assert.ok(servicio.disponibilidad("costanera", "2027-03-12", 2).includes("21:00"));
});

test("usa la ocupación máxima y no la suma de turnos que no coinciden", () => {
  const { servicio } = nuevo();
  ocupar(servicio, "20:00", 15); // hasta las 22:00
  ocupar(servicio, "22:00", 15); // desde las 22:00
  // Un grupo a las 21:00 convive con 15 personas, nunca con 30.
  assert.ok(servicio.disponibilidad("costanera", "2027-03-12", 9).includes("21:00"));
  assert.ok(!servicio.disponibilidad("costanera", "2027-03-12", 10).includes("21:00"));
});

test("cancelar libera el lugar y se puede repetir sin error", () => {
  const { servicio } = nuevo();
  ocupar(servicio, "21:00", 20);
  const { reserva } = servicio.crear(datos());
  assert.ok(!servicio.disponibilidad("costanera", "2027-03-12", 1).includes("21:00"));
  servicio.cancelar(reserva.codigo, reserva.telefono);
  assert.equal(servicio.cancelar(reserva.codigo, reserva.telefono).estado, "cancelada");
  assert.ok(servicio.disponibilidad("costanera", "2027-03-12", 4).includes("21:00"));
});

test("un teléfono equivocado no permite ver ni cancelar", () => {
  const { almacen, servicio } = nuevo();
  const { reserva } = servicio.crear(datos());
  falla(() => servicio.buscar(reserva.codigo, "3435559999"), "NO_ENCONTRADA");
  falla(() => servicio.cancelar(reserva.codigo, "3435559999"), "NO_ENCONTRADA");
  assert.equal(almacen.leer()[0]?.estado, "confirmada");
});

test("rechaza datos inválidos", () => {
  const { almacen, servicio } = nuevo();
  falla(() => servicio.crear(datos({ fecha: "2027-02-30" })), "FECHA_INVALIDA");
  falla(() => servicio.crear(datos({ fecha: "12/03/2027" })), "FECHA_INVALIDA");
  falla(() => servicio.crear(datos({ fecha: "2027-03-09" })), "FECHA_PASADA");
  falla(() => servicio.crear(datos({ fecha: "2027-03-10", hora: "13:00" })), "FECHA_PASADA");
  falla(() => servicio.crear(datos({ fecha: "2027-03-15" })), "CERRADO");
  falla(() => servicio.crear(datos({ hora: "17:00" })), "HORARIO_INVALIDO");
  falla(() => servicio.crear(datos({ personas: 0 })), "PERSONAS_INVALIDAS");
  falla(() => servicio.crear(datos({ personas: 11 })), "GRUPO_GRANDE");
  falla(() => servicio.crear(datos({ telefono: "555" })), "TELEFONO_INVALIDO");
  assert.equal(almacen.leer().length, 0);
});

test("el archivo conserva las reservas, y uno dañado falla en vez de perderlas", () => {
  const carpeta = mkdtempSync(join(tmpdir(), "reservas-"));
  try {
    const ruta = join(carpeta, "datos", "reservas.json");
    const { reserva } = new ServicioDeReservas(new AlmacenEnArchivo(ruta), ahora).crear(datos());
    const reiniciado = new ServicioDeReservas(new AlmacenEnArchivo(ruta), ahora);
    assert.equal(reiniciado.buscar(reserva.codigo, reserva.telefono).personas, 4);
    writeFileSync(ruta, "{dañado");
    assert.throws(() => reiniciado.crear(datos()), SyntaxError);
  } finally {
    rmSync(carpeta, { recursive: true });
  }
});
