import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Reserva {
  codigo: string;
  sucursal: string;
  fecha: string; // AAAA-MM-DD
  hora: string; // HH:MM
  personas: number;
  nombre: string;
  telefono: string; // solo dígitos
  estado: "confirmada" | "cancelada";
}

export interface Almacen {
  leer(): Reserva[];
  guardar(reservas: Reserva[]): void;
}

export class AlmacenEnMemoria implements Almacen {
  private reservas: Reserva[];
  constructor(reservas: Reserva[] = []) {
    this.reservas = structuredClone(reservas);
  }
  leer(): Reserva[] {
    return structuredClone(this.reservas);
  }
  guardar(reservas: Reserva[]): void {
    this.reservas = structuredClone(reservas);
  }
}

/** Guarda en un archivo temporal y lo renombra, para no dejar un JSON a medio escribir. */
export class AlmacenEnArchivo implements Almacen {
  constructor(private readonly ruta: string) {}

  leer(): Reserva[] {
    try {
      return JSON.parse(readFileSync(this.ruta, "utf8")) as Reserva[];
    } catch (error) {
      // Solo un archivo inexistente equivale a "sin reservas". Uno dañado debe fallar.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  guardar(reservas: Reserva[]): void {
    mkdirSync(dirname(this.ruta), { recursive: true });
    const temporal = `${this.ruta}.${process.pid}.tmp`;
    writeFileSync(temporal, JSON.stringify(reservas, null, 2));
    renameSync(temporal, this.ruta);
  }
}
