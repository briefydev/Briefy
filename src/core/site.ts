const COUNTRY = 2;
const SECOND_LEVEL = 3;
const IP = /^[\d.]+$|:/u;

/** A site's last two labels, three under a country's short second level; an address is itself. */
export const siteOf = (host: string): string => {
  if (IP.test(host)) return host;
  const labels = host.split('.');
  const [top = '', second = ''] = [...labels].reverse();
  const country = labels.length >= SECOND_LEVEL && top.length === COUNTRY && second.length <= SECOND_LEVEL;
  return labels.slice(country ? -SECOND_LEVEL : -COUNTRY).join('.');
};
