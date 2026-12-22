// A vendor names the model that served an answer, or names none. The model Briefy asked for is a different fact: said
// as the served one, a vendor that answered on another model could never be seen.

/** **The model an answer ran on, as every screen says it**: the one its vendor named, else the one it was asked for, said as that; '' where neither is known. */
export const servedSaid = (served: string | null | undefined, asked: string | null | undefined): string => {
  if (served !== null && served !== undefined && served !== '') return served;
  return asked === null || asked === undefined || asked === '' ? '' : `${asked} (asked for)`;
};
