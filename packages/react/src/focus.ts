/** Opens a course of action at a moment in its playback, such as from evidence in a decision matrix. */
const starts = new Map<string, number>();

export function openAt(select: (id: string) => void, id: string, minutes: number): void {
  starts.set(id, minutes);
  select(id);
}

/** The moment to open at, used once. */
export function takeStart(id: string): number | undefined {
  const t = starts.get(id);
  starts.delete(id);
  return t;
}
