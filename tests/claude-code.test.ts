import assert from "node:assert/strict";
import { test } from "node:test";
import { EvaluacionInterrumpida, entornoLimpio, interpretar } from "../evals/claude-code.js";

const NOMBRES = ["cancelar_reserva", "consultar_disponibilidad", "consultar_reserva", "crear_reserva"];

/** Salida de Claude Code con lo mínimo que lee la evaluación. */
const salidaDe = (inicio = {}, final = {}, extra: object[] = []) =>
  [
    {
      type: "system", subtype: "init", apiKeySource: "none",
      tools: NOMBRES.map((n) => `mcp__reservas__${n}`), ...inicio,
    },
    ...extra,
    {
      type: "assistant",
      message: {
        model: "modelo-x",
        content: [{ type: "tool_use", name: "mcp__reservas__crear_reserva", input: { personas: 4 } }],
      },
    },
    {
      type: "result", subtype: "success", is_error: false, result: "Listo.",
      usage: { input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 7 }, ...final,
    },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n");

test("lee llamadas, texto y tokens de Claude Code", () => {
  assert.deepEqual(interpretar(salidaDe(), "modelo-x"), {
    texto: "Listo.",
    entrada: 105,
    salida: 7,
    llamadas: [{ nombre: "crear_reserva", argumentos: { personas: 4 } }],
  });
});

test("corta sin puntuar si hay riesgo de costo o la configuración no es la esperada", () => {
  const usoExtra = [{ type: "rate_limit_event", rate_limit_info: { isUsingOverage: true } }];
  for (const salida of [
    "",
    salidaDe({ apiKeySource: "ANTHROPIC_API_KEY" }),
    salidaDe({ tools: ["Bash"] }),
    salidaDe({}, { is_error: true, result: "límite alcanzado" }),
    salidaDe({}, {}, usoExtra),
  ]) {
    assert.throws(() => interpretar(salida, "modelo-x"), EvaluacionInterrumpida);
  }
  assert.throws(() => interpretar(salidaDe(), "modelo-y"), /otro modelo/);
});

test("no le pasa claves de API a Claude Code", () => {
  const limpio = entornoLimpio({ PATH: "/bin", ANTHROPIC_API_KEY: "x", CLAUDECODE: "1" });
  assert.deepEqual(limpio, { PATH: "/bin" });
});
