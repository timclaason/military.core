/** A passage an editor wants to comment on. The app shows the comment form; `cancel` removes the highlight. */
export interface PendingComment {
  /** Where in the content the comment points, such as a cell or a text range's ID. */
  anchor: string;
  quote: string;
  cancel: () => void;
}
