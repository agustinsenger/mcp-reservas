import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AlmacenEnMemoria } from "../src/almacen.js";
import { ServicioDeReservas } from "../src/servicio.js";
import { crearServidor } from "../src/servidor.js";
import { AHORA, type Caso, type Llamada } from "./casos.js";

/** Cada caso usa su propio servidor MCP, con reservas y fecha conocidas. */
export async function abrirEntorno(caso: Caso) {
  const almacen = new AlmacenEnMemoria(caso.previas);
  const servidor = crearServidor(new ServicioDeReservas(almacen, () => AHORA));
  const cliente = new Client({ name: "evaluacion", version: "1.0.0" });
  const [ladoCliente, ladoServidor] = InMemoryTransport.createLinkedPair();
  await servidor.connect(ladoServidor);
  await cliente.connect(ladoCliente);

  const llamadas: Llamada[] = [];
  return {
    almacen,
    llamadas,
    herramientas: async () => (await cliente.listTools()).tools,
    llamar: async (nombre: string, argumentos: Record<string, unknown>) => {
      llamadas.push({ nombre, argumentos });
      const r = await cliente.callTool({ name: nombre, arguments: argumentos });
      const texto = (r.content as { type: string; text?: string }[])
        .map((b) => b.text ?? "")
        .join("\n");
      return { texto, error: r.isError === true };
    },
    cerrar: () => cliente.close(),
  };
}
export type Entorno = Awaited<ReturnType<typeof abrirEntorno>>;
