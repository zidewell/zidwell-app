import { describe, expect, it } from "vitest";
import { htmlToPlainText } from "@/lib/html-text";

describe("htmlToPlainText", () => {
  it("removes rich-text tags", () => {
    expect(htmlToPlainText("<p>Hello <strong>world</strong></p>")).toBe(
      "Hello world",
    );
  });

  it("keeps paragraph, list, and line-break spacing readable", () => {
    expect(
      htmlToPlainText(
        "<p>First line</p><ul><li>One</li><li>Two</li></ul><p>Break<br>here</p>",
      ),
    ).toBe("First line\n• One\n• Two\nBreak\nhere");
  });

  it("decodes common HTML entities", () => {
    expect(htmlToPlainText("<p>Fish &amp; chips&nbsp;</p>")).toBe(
      "Fish & chips",
    );
  });

  it("drops script and style content", () => {
    expect(
      htmlToPlainText("<style>.x{}</style><script>alert(1)</script>Safe text"),
    ).toBe("Safe text");
  });

  it("uses the fallback when there is no readable text", () => {
    expect(htmlToPlainText(null)).toBe("No description");
    expect(htmlToPlainText("<p> </p>", "Nothing here")).toBe("Nothing here");
  });
});
