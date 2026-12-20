/** "Kim, Lea and Tom", or "Kim, Lea, Tom and 4 more" when there are more than `max`. */
export function listNames(names: string[], max = 5): string {
  const shown = names.length > max ? [...names.slice(0, max - 1), `${names.length - max + 1} more`] : names;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}
