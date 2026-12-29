/**
 * Ciclo de visitas de duas semanas com âncora fixa.
 * A semana de segunda a domingo que começa em 11/01/2027 é a Semana 1, e as
 * semanas seguintes alternam sem reiniciar na virada do ano.
 * Manter igual a `cycle()` em supabase/functions/google-calendar/model.ts.
 */
export const CYCLE_ANCHOR_MONDAY = { year: 2027, month: 0, day: 11 };
const DAY = 86400000;

export function getCycleWeek(date: Date): 1 | 2 {
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const monday = day - ((date.getDay() + 6) % 7) * DAY;
  const anchor = Date.UTC(CYCLE_ANCHOR_MONDAY.year, CYCLE_ANCHOR_MONDAY.month, CYCLE_ANCHOR_MONDAY.day);
  const weeks = Math.round((monday - anchor) / (7 * DAY));
  return ((weeks % 2) + 2) % 2 === 0 ? 1 : 2;
}
