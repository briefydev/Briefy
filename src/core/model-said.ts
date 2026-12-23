// A vendor names the model that served an answer, or names none. The model Briefy asked for is a different fact: said
// as the served one, a vendor that answered on another model could never be seen.

/** **The model an answer ran on, as every screen says it**: the one its vendor named, else the one it was asked for, said as that; '' where neither is known. */
export const servedSaid = (served: string | null | undefined, asked: string | null | undefined): string => {
  if (served !== null && served !== undefined && served !== '') return served;
  return asked === null || asked === undefined || asked === '' ? '' : `${asked} (asked for)`;
};

/** What an installed CLI's row asks for when it leaves the model to the CLI: no model's name. */
const UNNAMED = 'default';
/** The name a call is counted under: the model it asked for, or what answered where it asked for none by name. */
export const countedAs = (asked: string, served: string | undefined): string => (asked === UNNAMED && served !== undefined && served !== '' ? served : asked);
