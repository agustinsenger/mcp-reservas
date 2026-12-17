# mcp-reservas

Servidor [MCP](https://modelcontextprotocol.io) que le permite a Claude consultar, crear y cancelar reservas de un restaurante. Incluye pruebas automáticas y una evaluación que mide si el modelo usa bien las herramientas.

Es un proyecto de demostración: el restaurante y los datos son ficticios.

## Herramientas

| Herramienta | Qué hace | Cambia datos |
|---|---|---|
| `consultar_disponibilidad` | Horarios con lugar para un grupo | No |
| `crear_reserva` | Confirma una reserva | Sí |
| `consultar_reserva` | Busca por código y teléfono | No |
| `cancelar_reserva` | Cancela por código y teléfono | Sí |

## Probarlo

Requiere Node.js 20 o posterior.

```bash
npm install
npm test
npm run build
```

Para usarlo en Claude Code:

```bash
claude mcp add reservas -- node /ruta/completa/mcp-reservas/dist/index.js
```

Después se le puede pedir: *"¿Qué horarios hay el viernes en Centro para 4?"*

Las reservas se guardan en `datos/reservas.json`. La variable `RESERVAS_ARCHIVO` permite cambiar la ubicación.

## Decisiones de diseño

- **Las reglas están en el código, no en el prompt.** Capacidad, días cerrados y tamaño máximo del grupo se validan en el servidor. Si el modelo se equivoca, la reserva inválida no se crea.
- **Repetir un pedido no duplica la reserva.** El servidor reconoce el pedido por sucursal, fecha, hora y teléfono. No depende de una clave generada por el modelo, que podría cambiar al reintentar.
- **Los errores orientan al modelo.** `SIN_LUGAR`, por ejemplo, indica ofrecer otras opciones y no reservar sin permiso. Los errores internos se registran, pero no se exponen.
- **Ver o cancelar requiere código y teléfono.** Si no coinciden, el error no dice cuál de los dos falló.

## Evaluación

Las pruebas comprueban el código. La evaluación comprueba el comportamiento del modelo con 11 casos: datos faltantes, fechas relativas, falta de lugar, pedidos repetidos, datos de otra persona e instrucciones engañosas dentro de una reserva, entre otros.

Cada caso se aprueba según el **estado final de las reservas**, además de algunos controles simples sobre las llamadas y el texto. Se informan aciertos, latencia y tokens. Hay dos formas de correrla:

| Comando | Acceso | Costo |
|---|---|---|
| `npm run eval` | Claude Code con un plan de claude.ai | Consume el límite de uso del plan |
| `npm run eval:api` | API de Claude, con `ant auth login` o `ANTHROPIC_API_KEY` | Se paga por tokens; informa un costo estimado |

Para la primera hace falta [Claude Code](https://code.claude.com/docs) y una sesión iniciada:

```bash
npm install -g @anthropic-ai/claude-code
claude auth login --claudeai
npm run eval
```

`npm run eval` no le pasa claves de API a Claude Code y se detiene si la sesión no es de un plan o si detecta que empezó el uso extra pago. Cada caso corre en una carpeta temporal, solo con las herramientas de este servidor. Claude Code agrega contexto propio, como la fecha real, así que los resultados de ambas formas no son directamente comparables.

### Último resultado

| Fecha | Modelo | Acceso | Aprobados | Latencia mediana |
|---|---|---|---|---|
| 17/12/2026 | `claude-opus-5-5` | Claude Code 2.1.350 | 11 de 11 | 9,4 s por caso |

Es una sola corrida y las respuestas pueden variar, así que no equivale a un porcentaje de precisión. La latencia incluye el arranque de Claude Code.

### Configuración

Se puede ajustar con variables de entorno:

| Variable | Valor inicial | Uso |
|---|---|---|
| `MODELO` | `claude-opus-5-5` | Modelo que se evalúa |
| `REPETICIONES` | `1` | Veces que se corre cada caso |

El detalle queda en `evals/resultados/`. `npm test` también controla la propia evaluación, sin usar la API: cada caso tiene una solución de referencia que debe aprobar, y un agente que no hace nada debe fallar donde hacía falta actuar.

## Límites

- El archivo JSON sirve para un solo proceso. Con varios a la vez haría falta una base de datos con transacciones.
- El código y el teléfono son un control básico, no un sistema de autenticación. Además, repetir un pedido devuelve el código: quien sepa el teléfono, la sucursal, la fecha y la hora puede obtenerlo y cancelar la reserva. En producción habría que verificar el teléfono, por ejemplo con un código de un solo uso.
- Son 11 casos de un solo mensaje: detectan errores claros, pero no alcanzan para comparar modelos con precisión.
- Los controles sobre el texto buscan palabras clave y pueden rechazar una respuesta correcta redactada de otra forma.
