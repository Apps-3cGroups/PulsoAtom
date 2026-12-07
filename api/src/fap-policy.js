import { z } from 'zod';

export const FAP_POLICY_VERSION = 2;
const units = z.record(z.string().regex(/^[A-Z]{2}$/), z.string().regex(/^[A-Z0-9_-]{1,24}$/));

// Business mapping supplied on 2026-12-07. PN and RD in the source are
// normalized to the ISO codes used by Atom (PA and DO). AP/APO is not a country.
const confirmedCountryUnits = Object.freeze({
  HN: 'FA', SV: 'FE', CR: 'CR', GT: 'FG', PA: 'FP', NI: 'FV', MX: 'FM', DO: 'FD',
});

// Country/unit assignments are explicit. An unknown country must never inherit
// Honduras's unit, even when an advisor happens to have the same FA alias.
export function fapCountryUnits(env = process.env) {
  const configured = units.parse(JSON.parse(env.FAP_COUNTRY_UNITS || '{}'));
  return units.parse({ ...confirmedCountryUnits, HN: env.FAP_AUTOMATIC_HN_UNIT || confirmedCountryUnits.HN,
    ...configured });
}

export function immediateFapReason(status) {
  return status === 'omision_confirmada'
    ? 'No se encontró registro del faltante en FA Procesos al consultar después de la evaluación.'
    : 'Los faltantes detectados tienen registros verificados en FA Procesos al momento de la consulta.';
}
