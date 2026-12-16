import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { ejecutarAgente } from "./agente.js";
import { CASOS, type Caso } from "./casos.js";
import { abrirEntorno } from "./entorno.js";

const MODELO = process.env.MODELO ?? "claude-opus-5-5";
const REPETICIONES = Number(process.env.REPETICIONES ?? 1);
if (!Number.isInteger(REPETICIONES) || REPETICIONES < 1) {
  throw new Error("REPETICIONES debe ser un entero de 1 o más.");
}
/** USD por millón de tokens [entrada, salida]. Verificar antes de usar para presupuestar. */
const PRECIOS: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

const api = new Anthropic();

async function correrCaso(caso: Caso, repeticion: number) {
  const entorno = await abrirEntorno(caso);
  const inicio = performance.now();
  let corrida = { texto: "", entrada: 0, salida: 0 };
  let problemas: string[];
  try {
    corrida = await ejecutarAgente(api, MODELO, caso.mensaje, entorno);
    problemas = caso.evaluar({
      reservas: entorno.almacen.leer(),
      llamadas: entorno.llamadas,
      texto: corrida.texto,
    });
  } catch (error) {
    // Credenciales, red o límites de uso no son errores del modelo: cortar sin puntuar.
    if (error instanceof Anthropic.AnthropicError) {
      console.error(`Evaluación interrumpida, sin resultado: ${error.message}`);
      process.exit(2);
    }
    problemas = [`no terminó: ${(error as Error).message}`];
  } finally {
    await entorno.cerrar();
  }
  return {
    caso: caso.id,
    repeticion,
    aprobado: problemas.length === 0,
    problemas,
    ms: Math.round(performance.now() - inicio),
    ...corrida,
    llamadas: entorno.llamadas,
  };
}

const filas: Awaited<ReturnType<typeof correrCaso>>[] = [];
for (let n = 1; n <= REPETICIONES; n++) {
  for (const caso of CASOS) {
    const fila = await correrCaso(caso, n);
    filas.push(fila);
    const detalle = fila.problemas.length ? ` -> ${fila.problemas.join("; ")}` : "";
    console.log(
      `${fila.aprobado ? "OK   " : "FALLA"} ${fila.caso} (${fila.ms} ms, ` +
        `${fila.entrada}+${fila.salida} tokens)${detalle}`,
    );
  }
}

const sumar = (campo: "entrada" | "salida") => filas.reduce((t, f) => t + f[campo], 0);
const tiempos = filas.map((f) => f.ms).sort((a, b) => a - b);
const precio = PRECIOS[MODELO];
const resumen = {
  modelo: MODELO,
  fecha: new Date().toISOString(),
  aprobados: filas.filter((f) => f.aprobado).length,
  total: filas.length,
  latenciaMedianaMs: tiempos[Math.floor(tiempos.length / 2)],
  latenciaMaximaMs: tiempos.at(-1),
  tokensEntrada: sumar("entrada"),
  tokensSalida: sumar("salida"),
  costoUsd: precio
    ? Number(((sumar("entrada") * precio[0] + sumar("salida") * precio[1]) / 1e6).toFixed(4))
    : null,
};
console.log("\n", resumen);

const carpeta = fileURLToPath(new URL("./resultados/", import.meta.url));
mkdirSync(carpeta, { recursive: true });
const archivo = `${carpeta}${resumen.fecha.replace(/[:.]/g, "-")}.json`;
writeFileSync(archivo, JSON.stringify({ resumen, filas }, null, 2));
console.log(`Detalle: ${archivo}`);
if (resumen.aprobados < resumen.total) process.exitCode = 1;
