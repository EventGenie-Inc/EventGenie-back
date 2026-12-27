// Text as the readable part of an address: accents dropped (é → e), "&" as
// "and", every run of anything else one hyphen, cut to maxLength. Empty for
// text with no Latin letter or digit.
export const slugify = (text: string, maxLength: number): string =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
