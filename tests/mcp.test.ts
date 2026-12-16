import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { HORARIOS, SUCURSALES } from "../src/servicio.js";

/** Próximo miércoles que sigue siendo futuro en cualquier huso horario. */
function proximoMiercoles(): string {
  const dia = new Date(Date.now() + 2 * 86_400_000);
  while (dia.getUTCDay() !== 3) dia.setUTCDate(dia.getUTCDate() + 1);
  return dia.toISOString().slice(0, 10);
}

test("funciona de punta a punta por stdio, como lo usaría Claude", async () => {
  const carpeta = mkdtempSync(join(tmpdir(), "reservas-"));
  const archivo = join(carpeta, "reservas.json");
  const cliente = new Client({ name: "prueba", version: "1.0.0" });
  const llamar = async (name: string, args: Record<string, unknown>) => {
    const r = await cliente.callTool({ name, arguments: args });
    const [bloque] = r.content as { text: string }[];
    return { error: r.isError === true, texto: bloque!.text };
  };
  try {
    await cliente.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["--import", "tsx", "src/index.ts"],
        env: { ...(process.env as Record<string, string>), RESERVAS_ARCHIVO: archivo },
        stderr: "ignore",
      }),
    );
    const { tools } = await cliente.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "cancelar_reserva",
      "consultar_disponibilidad",
      "consultar_reserva",
      "crear_reserva",
    ]);

    const fecha = proximoMiercoles();
    const libre = await llamar("consultar_disponibilidad", { sucursal: "centro", fecha, personas: 2 });
    assert.deepEqual(JSON.parse(libre.texto).horarios, [...HORARIOS]);

    const pedido = {
      sucursal: "centro", fecha, hora: "21:00", personas: 2,
      nombre: "Ana Ruiz", telefono: "3435550101",
    };
    const creada = JSON.parse((await llamar("crear_reserva", pedido)).texto);
    assert.match(creada.reserva.codigo, /^R-[0-9A-F]{8}$/);

    const ajena = await llamar("cancelar_reserva", {
      codigo: creada.reserva.codigo, telefono: "3435559999",
    });
    assert.equal(ajena.error, true);
    assert.equal(JSON.parse(ajena.texto).error, "NO_ENCONTRADA");

    const invalida = await llamar("crear_reserva", { ...pedido, sucursal: "luna" });
    assert.equal(invalida.error, true);
    assert.ok(!(Object.keys(SUCURSALES) as string[]).includes("luna"));

    writeFileSync(archivo, "{dañado");
    const interno = await llamar("crear_reserva", pedido);
    assert.equal(JSON.parse(interno.texto).error, "ERROR_INTERNO");
    assert.ok(!interno.texto.includes("JSON"), "no debe exponer detalles internos");
  } finally {
    await cliente.close();
    rmSync(carpeta, { recursive: true, force: true });
  }
});
