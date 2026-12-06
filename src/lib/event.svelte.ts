/** The time range the user is about to save ("Save event"). */
class EventRange {
  /** null when the save dialog is closed */
  range = $state<{ from: number; to: number } | null>(null);
}
export const eventRange = new EventRange();
