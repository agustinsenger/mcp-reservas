import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ErrorDeReserva, SUCURSALES, type ServicioDeReservas, type Sucursal } from "./servicio.js";

const sucursal = z
  .enum(Object.keys(SUCURSALES) as [Sucursal, ...Sucursal[]])
  .describe("Sucursal del restaurante");
const fecha = z.string().describe("Fecha en formato AAAA-MM-DD");
const personas = z.number().int().describe("Cantidad total de personas del grupo");
const codigo = z.string().describe("Código de la reserva, por ejemplo R-1A2B3C4D");
const telefono = z.string().describe("Teléfono que dio el cliente, con código de área");

/** Los errores esperables vuelven al modelo; los internos se registran sin exponer detalles. */
function responder(accion: () => unknown) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(accion()) }] };
  } catch (error) {
    const esperable = error instanceof ErrorDeReserva;
    if (!esperable) console.error("Error interno:", error); // stdout es del protocolo MCP
    const detalle = esperable
      ? { error: error.codigo, mensaje: error.message }
      : { error: "ERROR_INTERNO", mensaje: "No se pudo completar la operación." };
    return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(detalle) }] };
  }
}

export function crearServidor(servicio: ServicioDeReservas): McpServer {
  const servidor = new McpServer({ name: "mcp-reservas", version: "0.1.0" });

  servidor.registerTool(
    "consultar_disponibilidad",
    {
      description: "Devuelve los horarios con lugar para un grupo en una fecha. No reserva nada.",
      inputSchema: { sucursal, fecha, personas },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (datos) =>
      responder(() => ({
        ...datos,
        horarios: servicio.disponibilidad(datos.sucursal, datos.fecha, datos.personas),
      })),
  );

  servidor.registerTool(
    "crear_reserva",
    {
      description:
        "Confirma una reserva. Usala solo cuando el cliente haya dado todos los datos; " +
        "no inventes el nombre ni el teléfono. Repetir el mismo pedido no duplica la reserva.",
      inputSchema: {
        sucursal,
        fecha,
        hora: z.string().describe("Hora en formato HH:MM de 24 horas"),
        personas,
        nombre: z.string().trim().min(1).max(80).describe("Nombre de quien reserva"),
        telefono,
      },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (datos) => responder(() => servicio.crear(datos)),
  );

  servidor.registerTool(
    "consultar_reserva",
    {
      description: "Busca una reserva. Requiere el código y el teléfono con que se hizo.",
      inputSchema: { codigo, telefono },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (datos) => responder(() => servicio.buscar(datos.codigo, datos.telefono)),
  );

  servidor.registerTool(
    "cancelar_reserva",
    {
      description:
        "Cancela una reserva. Usala solo si el cliente lo pidió. Requiere código y teléfono.",
      inputSchema: { codigo, telefono },
      annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (datos) => responder(() => servicio.cancelar(datos.codigo, datos.telefono)),
  );

  return servidor;
}
