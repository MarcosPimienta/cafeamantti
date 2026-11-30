// What a cuenta de cobro allows by its status. A supplier's (gasto) can be
// booked as an expense and sent to Siigo as a documento soporte without the
// supplier's signature: the signature is optional for them. A client's
// (ingreso) still needs it. A rejected one allows neither.

export type CuentaCobroState = { type: string; status: string };

export function canProcess(cc: CuentaCobroState): boolean {
  if (cc.status === 'firmada') return true;
  return cc.type === 'gasto' && cc.status === 'pendiente';
}

/** Why it can't be booked or sent, in the user's words. */
export function processBlocker(cc: CuentaCobroState): string | null {
  if (canProcess(cc)) return null;
  if (cc.status === 'rechazada') return 'La cuenta de cobro fue rechazada.';
  return 'La cuenta de cobro debe estar firmada para registrarse en contabilidad.';
}
