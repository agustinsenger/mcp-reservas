import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AlmacenEnArchivo } from "../src/almacen.js";
import { ServicioDeReservas } from "../src/servicio.js";
import { crearServidor } from "../src/servidor.js";
import { AHORA } from "./casos.js";

/** El mismo servidor que src/index.ts, pero con la fecha fija de los casos. */
const ruta = process.env.RESERVAS_ARCHIVO;
if (!ruta) throw new Error("Falta RESERVAS_ARCHIVO.");

await crearServidor(new ServicioDeReservas(new AlmacenEnArchivo(ruta), () => AHORA)).connect(
  new StdioServerTransport(),
);
