/** How many characters the server takes. It refuses anything longer. */
export const TEXT_LIMITS = { comment: 600, talk: 1200, caption: 400, name: 40, bio: 220, vibe: 40 } as const;

export const isTooLong = (text: string, max: number): boolean => text.trim().length > max;
