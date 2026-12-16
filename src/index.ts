#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AlmacenEnArchivo } from "./almacen.js";
import { ServicioDeReservas } from "./servicio.js";
import { crearServidor } from "./servidor.js";

const ruta =
  process.env.RESERVAS_ARCHIVO ?? fileURLToPath(new URL("../datos/reservas.json", import.meta.url));

await crearServidor(new ServicioDeReservas(new AlmacenEnArchivo(ruta))).connect(
  new StdioServerTransport(),
);
