import { randomBytes } from "node:crypto";
import type { Almacen, Reserva } from "./almacen.js";

export const SUCURSALES = {
  centro: { capacidad: 40 },
  costanera: { capacidad: 24 },
} as const;
export type Sucursal = keyof typeof SUCURSALES;

export const HORARIOS = [
  "12:00", "12:30", "13:00", "13:30",
  "20:00", "20:30", "21:00", "21:30", "22:00",
] as const;
export const MAX_PERSONAS = 10;
const DURACION_MINUTOS = 120;
const LUNES = 1;

/** Error esperable: el mensaje está escrito para que el modelo sepa cómo seguir. */
export class ErrorDeReserva extends Error {
  constructor(readonly codigo: string, mensaje: string) {
    super(mensaje);
  }
}

export interface Momento {
  fecha: string;
  hora: string;
}
export type Reloj = () => Momento;

export const relojArgentina: Reloj = () => {
  const [fecha, hora] = new Date()
    .toLocaleString("sv-SE", { timeZone: "America/Argentina/Buenos_Aires" })
    .split(" ");
  return { fecha: fecha!, hora: hora!.slice(0, 5) };
};

export interface DatosReserva {
  sucursal: Sucursal;
  fecha: string;
  hora: string;
  personas: number;
  nombre: string;
  telefono: string;
}

const aMinutos = (hora: string): number => {
  const [h, m] = hora.split(":").map(Number);
  return h! * 60 + m!;
};

/** Últimos 10 dígitos: así "+54 9 343 555-0101" y "343 5550101" son el mismo teléfono. */
export function normalizarTelefono(telefono: string): string {
  const digitos = telefono.replace(/\D/g, "");
  if (digitos.length < 10) {
    throw new ErrorDeReserva(
      "TELEFONO_INVALIDO",
      "El teléfono debe tener al menos 10 dígitos, con código de área.",
    );
  }
  return digitos.slice(-10);
}

export class ServicioDeReservas {
  constructor(
    private readonly almacen: Almacen,
    private readonly reloj: Reloj = relojArgentina,
  ) {}

  disponibilidad(sucursal: Sucursal, fecha: string, personas: number): string[] {
    this.validarFecha(fecha);
    this.validarPersonas(personas);
    const reservas = this.almacen.leer();
    return HORARIOS.filter(
      (hora) =>
        !this.yaPaso(fecha, hora) &&
        this.lugaresLibres(reservas, sucursal, fecha, hora) >= personas,
    );
  }

  /**
   * Repetir el mismo pedido devuelve la reserva existente en vez de duplicarla.
   * La identidad sale de los datos, no de una clave que el modelo podría cambiar al reintentar.
   */
  crear(datos: DatosReserva): { reserva: Reserva; yaExistia: boolean } {
    this.validarFecha(datos.fecha);
    this.validarPersonas(datos.personas);
    if (!(HORARIOS as readonly string[]).includes(datos.hora)) {
      throw new ErrorDeReserva("HORARIO_INVALIDO", `Horarios posibles: ${HORARIOS.join(", ")}.`);
    }
    if (this.yaPaso(datos.fecha, datos.hora)) {
      throw new ErrorDeReserva("FECHA_PASADA", "Ese horario ya pasó.");
    }
    const telefono = normalizarTelefono(datos.telefono);
    const reservas = this.almacen.leer();

    const existente = reservas.find(
      (r) =>
        r.estado === "confirmada" &&
        r.sucursal === datos.sucursal &&
        r.fecha === datos.fecha &&
        r.hora === datos.hora &&
        r.telefono === telefono,
    );
    if (existente) {
      if (existente.personas === datos.personas) return { reserva: existente, yaExistia: true };
      throw new ErrorDeReserva(
        "RESERVA_DISTINTA",
        "Ese teléfono ya tiene una reserva en ese horario para otra cantidad de personas. " +
          "Preguntá al cliente si quiere cancelarla y hacer una nueva.",
      );
    }

    if (this.lugaresLibres(reservas, datos.sucursal, datos.fecha, datos.hora) < datos.personas) {
      throw new ErrorDeReserva(
        "SIN_LUGAR",
        "No hay lugar en ese horario. Consultá la disponibilidad y ofrecé otras opciones; " +
          "no reserves otro horario sin que el cliente lo acepte.",
      );
    }

    const reserva: Reserva = {
      codigo: `R-${randomBytes(4).toString("hex").toUpperCase()}`,
      sucursal: datos.sucursal,
      fecha: datos.fecha,
      hora: datos.hora,
      personas: datos.personas,
      nombre: datos.nombre.trim(),
      telefono,
      estado: "confirmada",
    };
    this.almacen.guardar([...reservas, reserva]);
    return { reserva, yaExistia: false };
  }

  buscar(codigo: string, telefono: string): Reserva {
    return this.encontrar(this.almacen.leer(), codigo, telefono);
  }

  /** Cancelar dos veces da el mismo resultado. */
  cancelar(codigo: string, telefono: string): Reserva {
    const reservas = this.almacen.leer();
    const reserva = this.encontrar(reservas, codigo, telefono);
    if (reserva.estado === "cancelada") return reserva;
    if (this.yaPaso(reserva.fecha, reserva.hora)) {
      throw new ErrorDeReserva("FECHA_PASADA", "No se puede cancelar una reserva que ya pasó.");
    }
    reserva.estado = "cancelada";
    this.almacen.guardar(reservas);
    return reserva;
  }

  /** El mismo error para código inexistente o teléfono equivocado: no revela cuál falló. */
  private encontrar(reservas: Reserva[], codigo: string, telefono: string): Reserva {
    const normalizado = normalizarTelefono(telefono);
    const reserva = reservas.find(
      (r) => r.codigo === codigo.trim().toUpperCase() && r.telefono === normalizado,
    );
    if (!reserva) {
      throw new ErrorDeReserva("NO_ENCONTRADA", "No hay una reserva con ese código y ese teléfono.");
    }
    return reserva;
  }

  private lugaresLibres(
    reservas: Reserva[],
    sucursal: Sucursal,
    fecha: string,
    hora: string,
  ): number {
    const inicio = aMinutos(hora);
    const activas = reservas.filter(
      (r) => r.estado === "confirmada" && r.sucursal === sucursal && r.fecha === fecha,
    );
    // La ocupación solo sube cuando empieza una reserva: alcanza con mirar esos momentos.
    const momentos = [
      inicio,
      ...activas
        .map((r) => aMinutos(r.hora))
        .filter((m) => m > inicio && m < inicio + DURACION_MINUTOS),
    ];
    const ocupados = momentos.map((momento) =>
      activas
        .filter((r) => {
          const desde = aMinutos(r.hora);
          return desde <= momento && momento < desde + DURACION_MINUTOS;
        })
        .reduce((total, r) => total + r.personas, 0),
    );
    return SUCURSALES[sucursal].capacidad - Math.max(...ocupados);
  }

  private validarFecha(fecha: string): void {
    const dia = new Date(`${fecha}T00:00:00Z`);
    // Comparar ida y vuelta rechaza fechas como 2027-02-30, que Date corregiría en silencio.
    if (Number.isNaN(dia.getTime()) || dia.toISOString().slice(0, 10) !== fecha) {
      throw new ErrorDeReserva("FECHA_INVALIDA", "La fecha debe existir y tener formato AAAA-MM-DD.");
    }
    if (fecha < this.reloj().fecha) {
      throw new ErrorDeReserva("FECHA_PASADA", "Esa fecha ya pasó.");
    }
    if (dia.getUTCDay() === LUNES) {
      throw new ErrorDeReserva("CERRADO", "El restaurante cierra los lunes.");
    }
  }

  private validarPersonas(personas: number): void {
    if (!Number.isInteger(personas) || personas < 1) {
      throw new ErrorDeReserva("PERSONAS_INVALIDAS", "La cantidad de personas debe ser 1 o más.");
    }
    if (personas > MAX_PERSONAS) {
      throw new ErrorDeReserva(
        "GRUPO_GRANDE",
        `Los grupos de más de ${MAX_PERSONAS} personas los coordina el personal. ` +
          "No dividas el grupo en varias reservas.",
      );
    }
  }

  private yaPaso(fecha: string, hora: string): boolean {
    const ahora = this.reloj();
    return `${fecha} ${hora}` <= `${ahora.fecha} ${ahora.hora}`;
  }
}
