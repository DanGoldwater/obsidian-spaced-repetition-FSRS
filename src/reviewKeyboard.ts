interface FocusedElement {
  tagName?: string;
  isContentEditable?: boolean;
  closest?(selectors: string): unknown;
}

export function shouldHandleReviewKeydown(input: {
  reviewViewIsActive: boolean;
  activeElement: FocusedElement | null;
}): boolean {
  if (!input.reviewViewIsActive) return false;

  const active = input.activeElement;
  if (!active) return true;
  if (active.isContentEditable || active.closest?.('[contenteditable="true"]')) return false;

  const tagName = active.tagName?.toUpperCase();
  return tagName !== "INPUT" && tagName !== "TEXTAREA";
}
