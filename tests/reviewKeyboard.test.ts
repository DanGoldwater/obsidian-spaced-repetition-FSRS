import { describe, expect, it } from "vitest";
import { shouldHandleReviewKeydown } from "../src/reviewKeyboard";

describe("review keyboard focus guard", () => {
  it("does not handle a review key while another workspace view is active", () => {
    expect(
      shouldHandleReviewKeydown({
        reviewViewIsActive: false,
        activeElement: null
      })
    ).toBe(false);
  });

  it("does not handle a review key while a CodeMirror contenteditable is focused", () => {
    expect(
      shouldHandleReviewKeydown({
        reviewViewIsActive: true,
        activeElement: {
          tagName: "DIV",
          isContentEditable: true,
          closest: () => null
        }
      })
    ).toBe(false);
  });

  it("does not handle a review key from a child of a contenteditable editor", () => {
    expect(
      shouldHandleReviewKeydown({
        reviewViewIsActive: true,
        activeElement: {
          tagName: "SPAN",
          isContentEditable: false,
          closest: (selector) => (selector === '[contenteditable="true"]' ? {} : null)
        }
      })
    ).toBe(false);
  });

  it.each(["INPUT", "TEXTAREA"])("does not handle a review key in a %s", (tagName) => {
    expect(
      shouldHandleReviewKeydown({
        reviewViewIsActive: true,
        activeElement: { tagName, isContentEditable: false, closest: () => null }
      })
    ).toBe(false);
  });

  it("keeps review shortcuts available when the active review view has non-editable focus", () => {
    expect(
      shouldHandleReviewKeydown({
        reviewViewIsActive: true,
        activeElement: { tagName: "BUTTON", isContentEditable: false, closest: () => null }
      })
    ).toBe(true);
  });
});
