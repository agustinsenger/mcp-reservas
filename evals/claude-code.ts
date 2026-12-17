import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AlmacenEnArchivo, type Reserva } from "../src/almacen.js";
import { SISTEMA, type Corrida } from "./agente.js";
import type { Caso, Llamada } from "./casos.js";

const PREFIJO = "mcp__reservas__";
const HERRAMIENTAS = [
  "cancelar_reserva",
  "consultar_disponibilidad",
  "consultar_reserva",
  "crear_reserva",
].map((h) => PREFIJO + h);
const LIMITE_MS = 5 * 60_000;

/** Problema ajeno al modelo (sesión, límites, configuración): corta la evaluación sin puntuar. */
export class EvaluacionInterrumpida extends Error {}

function ejecutable(): string {
  if (process.env.CLAUDE_EJECUTABLE) return process.env.CLAUDE_EJECUTABLE;
  if (process.platform !== "win32") return "claude";
  // En Windows npm instala un .cmd, que Node no puede ejecutar sin pasar por una consola.
  for (const carpeta of (process.env.PATH ?? "").split(delimiter)) {
    for (const ruta of ["claude.exe", "node_modules/@anthropic-ai/claude-code/bin/claude.exe"]) {
      if (carpeta && existsSync(join(carpeta, ruta))) return join(carpeta, ruta);
    }
  }
  throw new EvaluacionInterrumpida("no se encontró Claude Code en el PATH.");
}

/** Quita claves de API y ajustes heredados, para usar solo la sesión del plan. */
export function entornoLimpio(origen: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const conservar = new Set(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"]);
  return Object.fromEntries(
    Object.entries(origen).filter(([n]) => conservar.has(n) || !/^(ANTHROPIC|CLAUDE)/i.test(n)),
  );
}

function correr(args: string[], entrada: string, cwd: string) {
  return new Promise<{ codigo: number | null; salida: string; errores: string }>((ok, mal) => {
    const proceso = spawn(ejecutable(), args, {
      cwd,
      env: entornoLimpio(process.env),
      windowsHide: true,
      timeout: LIMITE_MS,
    });
    let salida = "";
    let errores = "";
    proceso.stdout.setEncoding("utf8").on("data", (t: string) => (salida += t));
    proceso.stderr.setEncoding("utf8").on("data", (t: string) => (errores += t));
    proceso.on("error", (e) => mal(new EvaluacionInterrumpida(e.message)));
    proceso.on("close", (codigo) => ok({ codigo, salida, errores }));
    proceso.stdin.on("error", () => {}); // si el proceso termina antes, lo informa "close"
    proceso.stdin.end(entrada);
  });
}

/** Exige una sesión de claude.ai: cualquier otra forma de acceso podría cobrarse por uso. */
export async function exigirSesionDelPlan(): Promise<void> {
  const { salida } = await correr(["auth", "status"], "", tmpdir());
  let estado: { loggedIn?: boolean; authMethod?: string };
  try {
    estado = JSON.parse(salida) as typeof estado;
  } catch {
    throw new EvaluacionInterrumpida("no se pudo leer el estado de la sesión de Claude Code.");
  }
  if (!estado.loggedIn) {
    throw new EvaluacionInterrumpida("falta iniciar sesión: claude auth login --claudeai");
  }
  if (estado.authMethod !== "claude.ai" && estado.authMethod !== "oauth_token") {
    throw new EvaluacionInterrumpida(
      `la sesión usa "${estado.authMethod}" y no un plan de claude.ai; podría tener costo.`,
    );
  }
}

interface Evento {
  type: string;
  subtype?: string;
  tools?: string[];
  apiKeySource?: string;
  rate_limit_info?: { isUsingOverage?: boolean };
  message?: { model?: string; content?: { type: string; name?: string; input?: unknown }[] };
  is_error?: boolean;
  result?: string;
  usage?: Record<string, unknown>;
}

/** Convierte la salida stream-json de Claude Code en lo que necesita la evaluación. */
export function interpretar(salida: string, modelo: string): Corrida & { llamadas: Llamada[] } {
  const eventos = salida
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Evento);

  const inicio = eventos.find((e) => e.type === "system" && e.subtype === "init");
  const final = eventos.find((e) => e.type === "result");
  if (!inicio || !final) throw new EvaluacionInterrumpida("Claude Code no devolvió un resultado.");
  if (inicio.apiKeySource && inicio.apiKeySource !== "none") {
    throw new EvaluacionInterrumpida("Claude Code usó una clave de API en vez del plan.");
  }
  if (eventos.some((e) => e.rate_limit_info?.isUsingOverage)) {
    throw new EvaluacionInterrumpida("se alcanzó el límite del plan y empezó el uso extra pago.");
  }
  if (final.is_error && final.subtype === "success") {
    throw new EvaluacionInterrumpida(final.result ?? "error de Claude Code.");
  }
  if ([...(inicio.tools ?? [])].sort().join() !== HERRAMIENTAS.join()) {
    throw new EvaluacionInterrumpida(`herramientas inesperadas: ${inicio.tools?.join(", ")}`);
  }

  const mensajes = eventos.filter((e) => e.type === "assistant").map((e) => e.message!);
  const otro = mensajes.find((m) => !m.model?.startsWith(modelo));
  if (otro) throw new Error(`respondió otro modelo: ${otro.model}`);
  if (final.subtype !== "success") throw new Error(`terminó con "${final.subtype}"`);

  const tokens = (campo: string) => Number(final.usage?.[campo] ?? 0);
  return {
    texto: final.result ?? "",
    entrada:
      tokens("input_tokens") +
      tokens("cache_creation_input_tokens") +
      tokens("cache_read_input_tokens"),
    salida: tokens("output_tokens"),
    llamadas: mensajes
      .flatMap((m) => m.content ?? [])
      .filter((b) => b.type === "tool_use")
      .map((b) => ({
        nombre: b.name!.replace(PREFIJO, ""),
        argumentos: b.input as Record<string, unknown>,
      })),
  };
}

/**
 * Corre un caso con Claude Code, que usa el plan de claude.ai. Trabaja en una carpeta temporal
 * vacía, sin herramientas propias, otros servidores MCP, ajustes ni memoria del usuario.
 */
export async function ejecutarConClaudeCode(
  modelo: string,
  caso: Caso,
): Promise<Corrida & { llamadas: Llamada[]; reservas: Reserva[] }> {
  const carpeta = mkdtempSync(join(tmpdir(), "eval-reservas-"));
  try {
    const trabajo = join(carpeta, "trabajo");
    mkdirSync(trabajo);
    const archivo = join(carpeta, "reservas.json");
    const almacen = new AlmacenEnArchivo(archivo);
    if (caso.previas) almacen.guardar(caso.previas);

    const configuracion = join(carpeta, "mcp.json");
    const servidor = {
      command: process.execPath,
      args: [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(new URL("./servidor.ts", import.meta.url)),
      ],
      env: { RESERVAS_ARCHIVO: archivo },
    };
    writeFileSync(configuracion, JSON.stringify({ mcpServers: { reservas: servidor } }));

    // Claude Code puede agregar la fecha real a la conversación.
    const sistema = `${SISTEMA}\nSi aparece otra fecha actual en la conversación, ignorala.`;
    const { salida, errores } = await correr(
      [
        "--print",
        "--output-format", "stream-json",
        "--verbose",
        "--model", modelo,
        "--system-prompt", sistema,
        "--tools", "",
        "--strict-mcp-config",
        "--mcp-config", configuracion,
        "--allowedTools", HERRAMIENTAS.join(","),
        "--permission-mode", "dontAsk",
        "--setting-sources", "",
        "--disable-slash-commands",
        "--no-chrome",
        "--no-session-persistence",
      ],
      caso.mensaje,
      trabajo,
    );
    if (!salida.trim()) {
      throw new EvaluacionInterrumpida(errores.trim() || "Claude Code no respondió.");
    }
    return { ...interpretar(salida, modelo), reservas: almacen.leer() };
  } finally {
    rmSync(carpeta, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
