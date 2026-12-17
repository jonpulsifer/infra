---
name: delete-comment
requires: [read, edit, bash]
description: >-
  Delete code comments under a path, after sorting each into tautology, stale,
  excuse or decision record: file a ticket for each excuse and move each decision
  onto its wiki page. Use when the comment ratchet fails, when asked to delete or
  audit comments, or on /delete-comment <path>.
metadata:
  wiki: https://docs.kthx.dev/reference/style-guide/#code-comments
---

# Delete comments

Code in this repo carries no comments. The rule is "Code comments" in
`docs/reference/style-guide.md`. `packages/comments` finds comments in every
language here and skips tool directives. `mise run comments:check` fails when a
file holds more comment lines than `packages/comments/baseline.json` allows.

## Steps

1. List the comments: `mise run comments:list <path>...`. With no path it lists
   the whole repo. Skip a file whose comments are only directives. The tool
   never reports them.
2. Read each comment block with the code around it, and give it one category:
   - Tautology: the code, names, types or tests already say it. Most comments
     that explain what the local code does are tautologies.
   - Stale: it names code, files or behaviour the tree no longer has, or it
     narrates history. Check with `rg` before you call it stale.
   - Excuse: it admits a shortcut, a crude cap or a known gap. A `ponytail:`,
     `TODO`, `FIXME` or `XXX` marker is always an excuse.
   - Decision record: an important constraint a maintainer would otherwise
     break, such as a vendor or protocol quirk, a security boundary, an
     ordering, or the reason for a value. Hold a high bar.
3. For each excuse, write a ticket at
   `.agent/plans/comment-excuses/issues/<NN>-<slug>.md`, numbered after the
   highest that exists, with `**Status:** needs-triage`, the source `path:line`,
   the shortcut and the proper fix. `docs/agents/issue-tracker.md` has the
   format. Never open a GitHub issue.
4. For each decision record, add a present-tense statement to the wiki page for
   the thing it decides, under the page's Rules or Limits section. Merge it
   with what the page already says, and keep within the page's word budget.
   Run `mise run docs:check`.
5. Delete the comments: `mise run comments:strip <path>...`. Format only the
   files that were already formatted. For example, Biome does not format
   `apps/wiki/`, so do not run Biome there.
6. Validate with the `validate-build` skill for each area you touched.
7. Tighten the ratchet: `mise run comments:update`, then
   `mise run comments:check`.

## Notes

- Strip deletes every counted comment in the paths you give it. Steps 3 and 4
  must happen first, because the comment text is gone afterwards. Use
  `git show HEAD:<path>` to read it again.
- A lexer mistake deletes code inside a string. Review `git diff` for `+`
  lines, and for any `-` line that is not a comment. A raw string that holds
  `//` or `#` is the usual cause. Fix the lexer and add a test case to
  `packages/comments/comments.test.ts`.
- A new tool directive belongs in `DIRECTIVES` in
  `packages/comments/comments.ts`, with a test.
- SQL migrations, `docs/`, Markdown and `testdata/` are not counted.
  `EXCLUDED` in `packages/comments/comments.ts` lists them.
- For a whole-repo pass, run `mise run comments:list` and split the blocks into
  chunks of about 300. Ask the owner before you fan the chunks out to
  subagents.
