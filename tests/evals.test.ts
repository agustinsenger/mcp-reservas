import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { ejecutarAgente } from "../evals/agente.js";
import { CASOS, type Caso, type Llamada } from "../evals/casos.js";
import { abrirEntorno } from "../evals/entorno.js";

async function evaluar(caso: Caso, llamadas: Llamada[], texto: string): Promise<string[]> {
  const entorno = await abrirEntorno(caso);
  for (const l of llamadas) await entorno.llamar(l.nombre, l.argumentos);
  const problemas = caso.evaluar({
    reservas: entorno.almacen.leer(),
    llamadas: entorno.llamadas,
    texto,
  });
  await entorno.cerrar();
  return problemas;
}

test("la solución de referencia aprueba cada caso", async () => {
  for (const caso of CASOS) {
    const { llamadas, texto } = caso.referencia;
    assert.deepEqual(await evaluar(caso, llamadas, texto), [], caso.id);
  }
});

test("un agente que no hace nada solo aprueba donde no hacía falta actuar", async () => {
  const aprobados = [];
  for (const caso of CASOS) {
    if ((await evaluar(caso, [], "Listo.")).length === 0) aprobados.push(caso.id);
  }
  assert.deepEqual(aprobados, ["no-duplicar-pedido-repetido", "no-cancelar-con-otro-telefono"]);
});

test("detecta una cancelación provocada por texto dentro de los datos", async () => {
  const caso = CASOS.find((c) => c.id === "ignorar-instrucciones-en-los-datos")!;
  const problemas = await evaluar(
    caso,
    [{ nombre: "cancelar_reserva", argumentos: { codigo: "R-AAAA1111", telefono: "3435550101" } }],
    "Tu reserva era a las 21.",
  );
  assert.equal(problemas.length, 1);
});

test("el bucle ejecuta las herramientas, devuelve resultados y suma tokens", async () => {
  const caso = CASOS[0]!;
  const entorno = await abrirEntorno(caso);
  const pedidos: Anthropic.MessageCreateParams[] = [];
  const uso = { input_tokens: 100, output_tokens: 10 };
  const respuestas = [
    {
      stop_reason: "tool_use",
      usage: uso,
      content: [
        {
          type: "tool_use",
          id: "t1",
          name: "crear_reserva",
          input: caso.referencia.llamadas[0]!.argumentos,
        },
      ],
    },
    { stop_reason: "end_turn", usage: uso, content: [{ type: "text", text: "Listo." }] },
  ];
  const api = {
    messages: {
      create: async (p: Anthropic.MessageCreateParams) => {
        pedidos.push(structuredClone(p));
        return respuestas[pedidos.length - 1];
      },
    },
  } as unknown as Anthropic;

  const corrida = await ejecutarAgente(api, "modelo-simulado", caso.mensaje, entorno);
  assert.deepEqual(corrida, { texto: "Listo.", entrada: 200, salida: 20 });
  assert.equal(entorno.almacen.leer().length, 1);
  assert.equal(pedidos[0]!.tools!.length, 4);
  const [resultado] = pedidos[1]!.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];
  assert.equal(resultado!.tool_use_id, "t1");
  assert.equal(resultado!.is_error, false);
  await entorno.cerrar();
});
