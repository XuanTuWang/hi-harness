export type Unread = { main: boolean; goalIds: string[] };

export function updateUnread(previous: Unread, { main, goalIds }: Unread): Unread {
  if (
    previous.main === main &&
    previous.goalIds.length === goalIds.length &&
    previous.goalIds.every((id, index) => id === goalIds[index])
  )
    return previous;
  return { main, goalIds };
}
