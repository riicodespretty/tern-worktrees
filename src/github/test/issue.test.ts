import { describe, expect, it } from "vite-plus/test";

import { issueBranchName } from "@/github/issue.ts";

const fixLabels = ["bug", "fix", "regression", "hotfix"];

describe("the prefix of issueBranchName", () => {
  it("uses fix for the Bug issue type without labels", () => {
    expect(issueBranchName(12, "Crash", { name: "Bug" }, [], fixLabels)).toBe(
      "fix/12-crash"
    );
  });

  it.each(fixLabels)("matches the %s label in any letter case", (label) => {
    expect(
      issueBranchName(
        12,
        "Crash",
        { name: "Feature" },
        [{ name: label.toUpperCase() }],
        fixLabels
      )
    ).toBe("fix/12-crash");
  });
});

describe(issueBranchName, () => {
  it("removes accents, a leading tag, issue references and English stop words", () => {
    expect(
      issueBranchName(
        342,
        "[UI] The café of the états (#342)",
        null,
        [],
        fixLabels
      )
    ).toBe("feat/342-cafe-etats");
  });

  it("keeps French words", () => {
    expect(
      issueBranchName(12, "la journée des données", null, [], fixLabels)
    ).toBe("feat/12-la-journee-des-donnees");
  });

  it.each([
    ["alpha [UI] beta", "alpha-ui-beta"],
    [" \t[UI] alpha", "alpha"],
    ["[UI]alpha", "alpha"],
  ])("removes only a leading tag from %s", (title, slug) => {
    expect(issueBranchName(12, title, null, [], fixLabels)).toBe(
      `feat/12-${slug}`
    );
  });

  it("removes issue references in parentheses without splitting the words next to them", () => {
    expect(issueBranchName(12, "alpha(#12)beta", null, [], fixLabels)).toBe(
      "feat/12-alphabeta"
    );
  });

  it("keeps title words that also name inherited object properties", () => {
    expect(
      issueBranchName(12, "Fix the constructor crash", null, [], fixLabels)
    ).toBe("feat/12-fix-constructor-crash");
  });

  it("drops straight apostrophes and typographic quotes without splitting words", () => {
    expect(
      issueBranchName(12, `« L'IA » “can't” "stop" #12`, null, [], fixLabels)
    ).toBe("feat/12-lia-cant-stop");
  });

  it.each(["a", "an", "and", "for", "in", "of", "on", "the", "to"])(
    "removes the stop word %s",
    (word) => {
      expect(
        issueBranchName(12, `${word} dashboard`, null, [], fixLabels)
      ).toBe("feat/12-dashboard");
    }
  );

  it("uses the fix labels of the options in any letter case in place of the defaults", () => {
    expect(
      issueBranchName(12, "Crash", null, [{ name: "Urgent" }], ["URGENT"])
    ).toBe("fix/12-crash");
    expect(
      issueBranchName(12, "Crash", null, [{ name: "bug" }], ["urgent"])
    ).toBe("feat/12-crash");
  });

  it("keeps the first five words", () => {
    expect(
      issueBranchName(
        12,
        "one two three four five six seven",
        null,
        [],
        fixLabels
      )
    ).toBe("feat/12-one-two-three-four-five");
  });

  it("keeps at most forty characters of whole words", () => {
    expect(
      issueBranchName(
        12,
        "abcdefghij klmnopqrst uvwxyzabcd efghijk z",
        null,
        [],
        fixLabels
      )
    ).toBe("feat/12-abcdefghij-klmnopqrst-uvwxyzabcd-efghijk");
    expect(
      issueBranchName(
        12,
        "abcdefghij klmnopqrst uvwxyzabcd efghijkl z",
        null,
        [],
        fixLabels
      )
    ).toBe("feat/12-abcdefghij-klmnopqrst-uvwxyzabcd");
  });

  it.each([
    "",
    "[UI] (#12) #34",
    "a the of",
    "!!!",
    "abcdefghijklmnopqrstuvwxyzabcdefghijklmno",
  ])("gives no words for %s", (title) => {
    expect(issueBranchName(12, title, null, [], fixLabels)).toBe("feat/12");
  });

  it("makes punctuation a separator and trims it", () => {
    expect(
      issueBranchName(
        12,
        "... crash@{startup} / then..retry.lock ---",
        null,
        [],
        fixLabels
      )
    ).toBe("feat/12-crash-startup-then-retry-lock");
  });

  it("does not take a part of a label as a fix label", () => {
    expect(
      issueBranchName(
        12,
        "Debug startup",
        { name: "Feature" },
        [{ name: "debug" }],
        ["bug"]
      )
    ).toBe("feat/12-debug-startup");
  });

  it("removes combining marks and keeps numbers of the title", () => {
    expect(issueBranchName(12, "Journée cafe\u0301 v2 #34", null, [], [])).toBe(
      "feat/12-journee-cafe-v2"
    );
  });
});
