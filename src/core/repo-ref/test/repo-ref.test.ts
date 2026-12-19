import { describe, expect, it } from "vite-plus/test";

import {
  nameWithOwner,
  parseGithubUrl,
  parseIssueRef,
  repoKey,
} from "@/core/repo-ref/repo-ref.ts";

describe(nameWithOwner, () => {
  it("joins the owner and the name", () => {
    expect(nameWithOwner({ name: "name", owner: "owner" })).toBe("owner/name");
  });
});

describe(repoKey, () => {
  it("gives the name with owner in lowercase letters", () => {
    expect(repoKey({ name: "Hello-World", owner: "OctoCat" })).toBe(
      "octocat/hello-world"
    );
  });
});

describe(parseGithubUrl, () => {
  it.each([
    [
      "git@github.com:riicodespretty/tern-worktrees.git",
      "riicodespretty",
      "tern-worktrees",
    ],
    ["git@github.com:owner/name", "owner", "name"],
    ["https://github.com/owner/name.git", "owner", "name"],
    ["https://github.com/owner/some.repo", "owner", "some.repo"],
  ])("parses %s", (url, owner, name) => {
    expect(parseGithubUrl(url)).toStrictEqual({ name, owner });
  });

  it.each([
    "https://gitlab.com/owner/name.git",
    "https://github.com/owner/name/extra",
    "xgit@github.com:owner/name",
    "git@github.com:owner/name.git.bak/x",
    "",
  ])("gives null for %s", (url) => {
    expect(parseGithubUrl(url)).toBeNull();
  });
});

describe(parseIssueRef, () => {
  it.each([
    ["https://github.com/octocat/hello-world/issues/342", "issue"],
    [
      "https://github.com/octocat/hello-world/issues/342/comments?foo=bar#issuecomment-1",
      "issue",
    ],
    [
      "https://github.com/octocat/hello-world/pull/342/files?diff=split#top",
      "pr",
    ],
  ])("parses %s", (text, kind) => {
    expect(parseIssueRef(text)).toStrictEqual({
      kind,
      number: "342",
      repo: { name: "hello-world", owner: "octocat" },
    });
  });

  it.each(["342", "#342"])(
    "parses the repository-relative issue %s",
    (text) => {
      expect(parseIssueRef(text)).toStrictEqual({
        kind: "issue",
        number: "342",
        repo: null,
      });
    }
  );

  it.each([
    "",
    "0",
    "#0",
    "-1",
    "#-1",
    "3.42",
    "342text",
    // oxlint-disable-next-line sonarjs/no-clear-text-protocols -- Reject insecure input. No request is made.
    "http://github.com/owner/repo/issues/342",
    "https://gitlab.com/owner/repo/issues/342",
    "garbagehttps://github.com/owner/repo/issues/342",
    "https://github.com/owner/repo/issues/0",
    "https://github.com/owner/repo/issues/-1",
    "https://github.com/owner/repo/issues/342text",
    "https://github.com/owner/repo/issues/",
    "https://github.com/owner/repo/pulls/342",
    "https://github.com/owner/repo/342",
    "https://github.com/owner/../issues/342",
    "https://github.com/owner/repo/issues/342.evil",
  ])("gives null for %s", (text) => {
    expect(parseIssueRef(text)).toBeNull();
  });
});
